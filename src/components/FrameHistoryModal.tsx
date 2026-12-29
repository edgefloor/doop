import { useEffect, useRef, useState } from 'react'
import { MAX_ORBIT_REFERENCES } from '../../shared/orbitContext'
import type { Frame, FrameVersion, FrameVersionInfo } from '../../shared/types'
import { api, ApiError, errorMessage } from '../lib/api'
import { beginMutation } from '../lib/editorMutation'
import { useComposedFrame } from '../lib/frameCompose'
import { useFrameSaves } from '../lib/frameSaves'
import { recordUpdate } from '../lib/history'
import { getLocale, useT } from '../lib/i18n'
import { askOrbit, versionReference } from '../lib/orbitContext'
import { frameHtmlReady } from '../lib/pages'
import { agentDisplayName } from '../lib/roleDisplayName'
import { canEditSelection, useStore } from '../lib/store'
import { timeAgo } from '../lib/time'
import { cn } from '../lib/utils'
import { AgentIcon } from './AgentIcon'
import { useReplyDraft } from './chatReply'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import { CheckIcon, PanelsDockedIcon, SparkIcon } from './ui/icons'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'

/** Only the selected revision needs its document. Keep the list and the live design
 *  in place while stepping through older directions, including after a failed read. */
export function FrameHistoryModal({ frame, onClose }: { frame: Frame; onClose: () => void }) {
  const live = useStore((s) => s.canvas?.frames.find((f) => f.id === frame.id))
  const t = useT()
  if (!live)
    return (
      <Modal onClose={onClose}>
        <ModalTitle>{t('panels.protoScreenGone')}</ModalTitle>
      </Modal>
    )
  return <History key={live.id} frame={live} onClose={onClose} />
}

function History({ frame, onClose }: { frame: Frame; onClose: () => void }) {
  const t = useT()
  const [versions, setVersions] = useState<FrameVersionInfo[] | null>(null)
  const [listAttempt, setListAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState(0)
  const [compare, setCompare] = useState(false)
  const [error, setError] = useState<string>()
  const [confirmAt, setConfirmAt] = useState<number>()
  const [busy, setBusy] = useState(false)
  const handoff = useRef(false)
  const opener = useRef<HTMLElement | null>(null)
  const canEdit = useStore(canEditSelection)
  const sending = useStore((s) => s.composerSend?.status === 'busy')
  const reply = useReplyDraft(frame.canvasId)
  const ready = useStore((s) => !s.streams[frame.id] && frameHtmlReady(s, frame.id))
  const saving = useFrameSaves((s) => !!s.pending[frame.id])
  const picked = versions?.[selected - 1]
  const label = picked ? 'v' + ((versions?.length ?? 0) - selected + 1) : t('panels.historyCurrent')
  const { loaded, retry } = useVersion(frame.id, picked?.id)
  const current = useComposedFrame(ready ? frame.html : '')
  const canRestore = canEdit && !frame.locked && !saving && ready && !!loaded
  const comparing = compare && !!picked

  useEffect(() => {
    let alive = true
    api
      .frameVersions(frame.id)
      .then((list) => alive && setVersions(list))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [frame.id, listAttempt])

  function reference() {
    if (!picked || !loaded || !canEdit) return
    const references = useStore.getState().orbitDraft?.context.references ?? []
    const attached = references.some((r) => r.kind === 'version' && r.frameId === frame.id && r.versionId === picked.id)
    if (!attached && references.length >= MAX_ORBIT_REFERENCES) {
      setError(t('panels.orbitLimit', { count: MAX_ORBIT_REFERENCES }))
      return
    }
    handoff.current = true
    onClose()
    askOrbit(
      frame.canvasId,
      { frameId: frame.id },
      attached ? references : [...references, versionReference(frame.id, picked.id, label)],
    )
  }

  function changed() {
    setCompare(true)
    setError(t('panels.historyChanged'))
  }

  async function restore() {
    if (!canEditSelection(useStore.getState())) return
    if (!picked || !canRestore || confirmAt !== frame.updatedAt) return changed()
    const mutation = beginMutation(frame.canvasId)
    setBusy(true)
    setError(undefined)
    try {
      const { frame: after, replaced } = await mutation.track(
        api.restoreFrameVersion(frame.id, picked.id, frame.updatedAt),
      )
      if (!mutation.current()) return
      recordUpdate(frame.id, replaced, { html: after.html, width: after.width, height: after.height }, true)
      const state = useStore.getState()
      const latest = state.canvas?.frames.find((f) => f.id === frame.id)
      if (latest && latest.updatedAt <= after.updatedAt) state.upsertFrame(after)
      state.pushNotice(t('panels.historyRestored', { name: after.name, when: timeAgo(picked.savedAt) }))
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) changed()
      else setError(errorMessage(err, t('panels.historyRestoreFailed')))
      setBusy(false)
    }
  }

  return (
    <Modal
      size="xl"
      className="flex h-[calc(var(--app-height)-32px)] sm:h-[min(680px,calc(var(--app-height)-32px))] sm:max-h-[calc(var(--app-height)-32px)] max-w-[min(1040px,calc(100vw-24px))] flex-col gap-4 max-sm:gap-3 max-sm:p-4"
      onClose={() => {
        if (!busy && confirmAt === undefined) onClose()
      }}
      showClose={!busy}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      onOpenAutoFocus={() => {
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
      }}
      onCloseAutoFocus={(event) => {
        if (handoff.current) event.preventDefault()
        else opener.current?.focus({ preventScroll: true })
      }}
    >
      <ModalTitle className="line-clamp-2 shrink-0 wrap-anywhere" title={frame.name}>
        {t('panels.historyTitle', { name: frame.name })}
      </ModalTitle>
      <div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row sm:gap-4">
        <Versions
          frame={frame}
          versions={versions ?? []}
          selected={selected}
          disabled={busy}
          select={(index) => {
            setError(undefined)
            setSelected(index)
          }}
        />
        <div
          className={cn('grid min-h-0 min-w-0 flex-1 gap-2', comparing && 'grid-rows-2 sm:grid-cols-2 sm:grid-rows-1')}
        >
          {picked && <Preview key={picked.id} title={label} version={loaded} retry={retry} />}
          {(!picked || comparing) && (
            <Preview
              title={t('panels.historyCurrent')}
              version={ready ? { ...frame, html: current.html } : undefined}
            />
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-body text-accent-ink">
          {error}
        </p>
      )}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 text-body text-ink-soft">
        {failed && (
          <>
            {t('panels.historyLoadFailed')}
            <Button
              onClick={() => {
                setFailed(false)
                setListAttempt(listAttempt + 1)
              }}
            >
              {t('common.retry')}
            </Button>
          </>
        )}
        {!failed && !versions && t('common.loading')}
        {!picked &&
          versions &&
          (versions.length === 0 ? (
            t('panels.historyEmpty')
          ) : (
            <Button variant="ghost" onClick={() => onClose()} className="ml-auto">
              {t('common.close')}
            </Button>
          ))}
        {picked && (
          <>
            <Button
              variant="bare"
              aria-pressed={comparing}
              aria-label={t('panels.historyCompare')}
              title={t('panels.historyCompare')}
              className="aria-pressed:bg-paper-deep aria-pressed:text-ink phone:h-10 max-sm:size-10 max-sm:p-0 max-sm:shadow-ring"
              onClick={() => setCompare(!compare)}
            >
              <PanelsDockedIcon size="rail" />
              <span className="max-sm:hidden">{t('panels.historyCompare')}</span>
            </Button>
            {canEdit && (
              <div className="ml-auto flex flex-wrap justify-end gap-2">
                <Button
                  className="phone:h-10 max-sm:px-2"
                  disabled={!canRestore || busy}
                  onClick={() => setConfirmAt(frame.updatedAt)}
                >
                  {busy ? t('panels.memoryRestoring') : t('panels.historyRestore')}
                </Button>
                {!frame.demo && !reply && (
                  <Button
                    className="phone:h-10 max-sm:px-2"
                    variant="primary"
                    disabled={!loaded || busy || sending}
                    onClick={reference}
                  >
                    <SparkIcon size="rail" className="max-sm:hidden" />
                    {t('panels.historyReference')}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmAt !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirmAt(undefined)
        }}
        title={t('panels.historyConfirm', { version: label })}
        description={t('panels.historyConfirmHint')}
        confirmLabel={t('panels.memoryRestore')}
        onConfirm={() => void restore()}
      />
    </Modal>
  )
}

function Versions({
  frame,
  versions,
  selected,
  disabled,
  select,
}: {
  frame: Frame
  versions: FrameVersionInfo[]
  selected: number
  disabled: boolean
  select: (index: number) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  /* A resize can turn the column into a horizontal strip with the picked
     version outside it. Leave ordinary scrolling alone. */
  useEffect(() => {
    const node = list.current
    if (!node) return
    const observer = new ResizeObserver(() => {
      node.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      className="flex shrink-0 gap-1 overflow-auto sm:w-40 sm:flex-col md:w-48"
      ref={list}
      role="listbox"
      aria-label={t('actions.versionHistory')}
      onKeyDown={(e) => {
        const count = versions.length
        let next = selected
        switch (e.key) {
          case 'ArrowDown':
          case 'ArrowRight':
            next = Math.min(count, selected + 1)
            break
          case 'ArrowUp':
          case 'ArrowLeft':
            next = Math.max(0, selected - 1)
            break
          case 'Home':
            next = 0
            break
          case 'End':
            next = count
            break
          default:
            return
        }
        e.preventDefault()
        const option = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]')[next]
        option?.focus()
        option?.click()
      }}
    >
      {[null, ...versions].map((version, index) => {
        const by = version?.savedBy ?? frame.updatedBy
        const date = new Date(version?.savedAt ?? frame.updatedAt)
        return (
          <Pressable
            key={version?.id ?? 'current'}
            role="option"
            aria-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            disabled={disabled}
            title={by + ' · ' + date.toLocaleString(getLocale())}
            className="w-[calc(50%-2px)] shrink-0 rounded-control px-3 py-2.5 max-sm:py-1.5 text-body hover:bg-sub aria-selected:bg-paper-deep sm:w-full"
            onClick={(event) => {
              select(index)
              event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }}
          >
            <span className="flex items-center justify-between gap-1 font-medium">
              {version ? 'v' + (versions.length - index + 1) : t('panels.historyCurrent')}
              {index === selected && <CheckIcon size="rail" className="text-brand" />}
            </span>
            <span className="mt-1 flex items-center gap-1 text-label text-ink-soft">
              {version?.savedByKind === 'agent' && <AgentIcon name={by} size={12} />}
              <span className="truncate">{version?.savedByKind === 'user' ? by : agentDisplayName(by)}</span>
            </span>
            <span className="mt-0.5 block truncate text-caption text-ink-soft">
              {date.toLocaleString(getLocale(), {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                second: '2-digit',
              })}
            </span>
          </Pressable>
        )
      })}
    </div>
  )
}

function useVersion(frameId: string, id?: string) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ id: string; version?: FrameVersion }>()
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    api.frameVersion(frameId, id, controller.signal).then(
      (version) => {
        if (!controller.signal.aborted) setResult({ id, version })
      },
      () => {
        if (!controller.signal.aborted) setResult({ id })
      },
    )
    return () => controller.abort()
  }, [frameId, id, attempt])
  const match = result && result.id === id ? result : undefined
  return {
    loaded: match?.version,
    retry:
      match && !match.version
        ? () => {
            setResult(undefined)
            setAttempt(attempt + 1)
          }
        : undefined,
  }
}

function Preview({
  title,
  version,
  retry,
}: {
  title: string
  version?: Pick<FrameVersion, 'html' | 'width' | 'height'>
  retry?: () => void
}) {
  const t = useT()
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [actual, setActual] = useState(false)
  useEffect(() => {
    if (!area.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect)
    })
    observer.observe(area.current)
    return () => observer.disconnect()
  }, [])
  const fit = version ? Math.min(1, size.width / version.width, size.height / version.height) : 1
  const scale = actual ? 1 : fit
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2 rounded-card bg-canvas p-3 max-md:p-2">
      <div className="flex min-h-7 items-center gap-2 text-label font-medium">
        <span className="truncate">{title}</span>
        {version && (
          <span className="truncate font-mono text-caption font-normal text-ink-soft">
            {Math.round(version.width)}×{Math.round(version.height)}
          </span>
        )}
        {version && fit < 1 && (
          <Button
            variant="bare"
            size="sm"
            className="ml-auto font-mono max-md:px-1.5 phone:h-9"
            aria-label={t(actual ? 'actions.zoomFit' : 'actions.zoom100')}
            onClick={() => setActual(!actual)}
          >
            {Math.round(scale * 100)}%
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1" ref={area}>
        {version ? (
          <div className="flex size-full overflow-auto">
            <div
              className="relative m-auto shrink-0 overflow-clip bg-white shadow-ring"
              style={{ width: version.width * scale, height: version.height * scale }}
            >
              <iframe
                className="pointer-events-none absolute origin-top-left border-0"
                title={title}
                srcDoc={version.html}
                sandbox=""
                tabIndex={-1}
                style={{ width: version.width, height: version.height, transform: `scale(${scale})` }}
              />
            </div>
          </div>
        ) : (
          <div
            className="flex size-full flex-col items-center justify-center gap-2 text-body text-ink-soft"
            role="status"
          >
            {retry ? (
              <>
                {t('panels.historyVersionFailed')}
                <Button onClick={retry}>{t('common.retry')}</Button>
              </>
            ) : (
              t('panels.historyLoadingVersion')
            )}
          </div>
        )}
      </div>
    </div>
  )
}
