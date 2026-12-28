import { agentDisplayName } from '../lib/roleDisplayName'
import { useEffect, useRef, useState } from 'react'
import type { Frame, FrameVersion, FrameVersionInfo } from '../../shared/types'
import { api, errorMessage } from '../lib/api'
import { recordUpdate } from '../lib/history'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { timeAgo } from '../lib/time'
import { AgentIcon } from './AgentIcon'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { ToggleChipGroup, ToggleChipItem } from './ui/toggle-chip'
import { ListMeta, ListRow, ListSummary, ListTitle } from './ui/list'
import { Modal, ModalActions, ModalLede, ModalSpacer, ModalTitle } from './ui/modal'
import { getLocale, t as translate, useT } from '@/lib/i18n'

/* a version is shown at its own size, scaled to fit the modal */
const PREVIEW_W = 696

type Shown = Pick<FrameVersion, 'html' | 'width' | 'height'>

/** A frame's design history: every state a later edit replaced, newest
 *  first, with the live design on top. Pick one to preview it at its own
 *  size; Restore puts it back (HTML and size) through the server, so the
 *  whole room sees it land. The server files the current design as a version
 *  first, so a restore can itself be undone from here — and ⌘Z reverts it
 *  locally like any other edit. */
export function FrameHistoryModal({ frame, onClose }: { frame: Frame; onClose: () => void }) {
  /* the live frame: the prop is a snapshot from the menu that opened us */
  const live = useStore((s) => s.canvas?.frames.find((f) => f.id === frame.id)) ?? frame
  /* a view or comment link may browse the history, not restore from it */
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  const opener = useRef<HTMLElement | null>(null)
  const [versions, setVersions] = useState<FrameVersionInfo[] | null>(null)
  const [selected, setSelected] = useState<FrameVersionInfo | 'current' | null>(null)
  const [compareCurrent, setCompareCurrent] = useState(false)
  const [loaded, setLoaded] = useState<FrameVersion | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const t = useT()

  useEffect(() => {
    let alive = true
    api
      .frameVersions(frame.id)
      .then((list) => alive && setVersions(list))
      .catch((err) => alive && setError(errorMessage(err, translate('panels.historyLoadFailed'))))
    return () => {
      alive = false
    }
  }, [frame.id])

  useEffect(() => {
    if (!selected || selected === 'current') return
    let alive = true
    api
      .frameVersion(frame.id, selected.id)
      .then((version) => alive && setLoaded(version))
      .catch((err) => alive && setError(errorMessage(err, translate('panels.historyVersionFailed'))))
    return () => {
      alive = false
    }
  }, [frame.id, selected])

  async function restore(version: FrameVersionInfo) {
    setBusy(true)
    setError(null)
    try {
      /* the undo copy is the server's, not this client's: during an agent's
         reveal the local frame holds only the HTML shown so far */
      const { frame: after, replaced } = await api.restoreFrameVersion(frame.id, version.id)
      recordUpdate(frame.id, replaced, { html: after.html, width: after.width, height: after.height })
      useStore.getState().upsertFrame(after)
      useStore.getState().pushNotice(t('panels.historyRestored', { name: after.name, when: timeAgo(version.savedAt) }))
      onClose()
    } catch (err) {
      setError(errorMessage(err, t('panels.historyRestoreFailed')))
      setBusy(false)
    }
  }

  /* who wrote the picked state, and when — known from the listing before its HTML loads */
  const previous = selected && selected !== 'current' ? selected : null
  const current = selected === 'current' || compareCurrent
  const picked = current
    ? {
        label: t(previous ? 'panels.historyBy' : 'panels.historyCurrentBy'),
        name: live.updatedBy,
        kind: undefined,
        at: live.updatedAt,
      }
    : previous
      ? { label: t('panels.historyBy'), name: previous.savedBy, kind: previous.savedByKind, at: previous.savedAt }
      : null
  const shown: Shown | null = current
    ? { html: live.html, width: live.width, height: live.height }
    : previous && loaded?.id === previous.id
      ? loaded
      : null

  return (
    <Modal
      size="xl"
      onClose={onClose}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onOpenAutoFocus={() => {
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
      }}
      onCloseAutoFocus={() => opener.current?.focus({ preventScroll: true })}
    >
      <div className="flex flex-wrap items-baseline gap-2.5">
        <ModalTitle className="break-words">{t('panels.historyTitle', { name: live.name })}</ModalTitle>
        {shown && (
          <Badge tone="outline" className="rounded-full px-2 py-px">
            {Math.round(shown.width)}×{Math.round(shown.height)}
          </Badge>
        )}
      </div>
      {error && <p className="mt-2.5 text-body text-accent-ink">{error}</p>}
      {picked ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {previous && versions && (
              <ToggleChipGroup
                className="gap-1"
                aria-label={t('panels.historyCompare')}
                value={current ? 'current' : 'previous'}
                disabled={busy}
                onValueChange={(value) => setCompareCurrent(value === 'current')}
              >
                <ToggleChipItem size="sm" className="phone:min-h-10" value="previous">
                  v{versions.length - versions.indexOf(previous)}
                </ToggleChipItem>
                <ToggleChipItem size="sm" className="phone:min-h-10" value="current">
                  {t('panels.historyCurrent')}
                </ToggleChipItem>
              </ToggleChipGroup>
            )}
            <div
              className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption wrap-anywhere text-ink-soft"
              aria-live="polite"
            >
              {picked.label} <Author name={picked.name} kind={picked.kind} /> ·{' '}
              {new Date(picked.at).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })}
            </div>
          </div>
          {shown ? (
            <VersionPreview title={live.name} version={shown} />
          ) : (
            <ModalLede>{t('panels.historyLoadingVersion')}</ModalLede>
          )}
          <ModalActions className="[&>button]:max-xs:flex-none">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setSelected(null)
                setCompareCurrent(false)
                setError(null)
              }}
            >
              {t('common.back')}
            </Button>
            <ModalSpacer />
            {previous && !current && !readOnly && (
              <Button variant="primary" disabled={busy || !shown} onClick={() => void restore(previous)}>
                {busy ? t('panels.memoryRestoring') : t('panels.memoryRestore')}
              </Button>
            )}
          </ModalActions>
        </>
      ) : (
        <>
          <ModalLede>{t('panels.historyLede')}</ModalLede>
          <div className="mt-3.5 overflow-hidden rounded-card border border-line bg-surface">
            <ListRow className="border-b-0" onClick={() => setSelected('current')}>
              <ListTitle>{t('panels.historyCurrent')}</ListTitle>
              <ListSummary>
                {Math.round(live.width)}×{Math.round(live.height)} · {kb(live.html.length)}
              </ListSummary>
              <ListMeta className="flex items-center gap-1">
                <Author name={live.updatedBy} /> · {timeAgo(live.updatedAt)}
              </ListMeta>
            </ListRow>
            {versions === null && !error && <ModalLede className="px-4 pb-3">{t('common.loading')}</ModalLede>}
            {versions?.length === 0 && <ModalLede className="px-4 pb-3">{t('panels.historyEmpty')}</ModalLede>}
            {(versions ?? []).map((v, i) => (
              <ListRow key={v.id} className="border-b-0 border-t border-line-soft" onClick={() => setSelected(v)}>
                <ListTitle>v{(versions?.length ?? 0) - i}</ListTitle>
                <ListSummary>
                  {Math.round(v.width)}×{Math.round(v.height)} · {kb(v.htmlBytes)}
                </ListSummary>
                <ListMeta className="flex items-center gap-1">
                  <Author name={v.savedBy} kind={v.savedByKind} /> · {timeAgo(v.savedAt)}
                </ListMeta>
              </ListRow>
            ))}
          </div>
          <ModalActions>
            <Button variant="ghost" onClick={onClose}>
              {t('common.close')}
            </Button>
          </ModalActions>
        </>
      )}
    </Modal>
  )
}

function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`
}

function Author({ name, kind }: { name: string; kind?: FrameVersion['savedByKind'] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {kind === 'agent' && <AgentIcon name={name} size={11} />}
      {kind === 'user' ? name : agentDisplayName(name)}
    </span>
  )
}

/** The version's HTML at its own size, scaled to fit; no scripts run. */
function VersionPreview({ title, version }: { title: string; version: Shown }) {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const height = viewport.height * 0.55
  const fitWidth = Math.min(1, (viewport.width - 68) / version.width, PREVIEW_W / version.width)
  /* Show a phone design end to end. Keep long pages legible and scrollable. */
  const scale = Math.min(fitWidth, Math.max(height / version.height, fitWidth * 0.65))
  return (
    <div className="mt-3.5 max-h-[55vh] overflow-auto rounded-card border border-line bg-sub">
      <div
        className="mx-auto overflow-hidden bg-surface"
        style={{ width: version.width * scale, height: version.height * scale }}
      >
        <iframe
          className="pointer-events-none origin-top-left border-0"
          title={title}
          srcDoc={version.html}
          sandbox=""
          tabIndex={-1}
          style={{ width: version.width, height: version.height, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  )
}
