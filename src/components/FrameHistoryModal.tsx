import { useEffect, useRef, useState } from 'react'
import { MAX_ORBIT_REFERENCES } from '../../shared/orbitContext'
import type { Frame, FrameVersion, FrameVersionInfo, OrbitFrameChange } from '../../shared/types'
import { api, ApiError, errorMessage } from '../lib/api'
import { beginMutation } from '../lib/editorMutation'
import { useComposedFrame } from '../lib/frameCompose'
import { useFrameSaves } from '../lib/frameSaves'
import { frameConflict } from '../lib/frameMutations'
import { push } from '../lib/history/push'
import { getLocale, useT } from '../lib/i18n'
import { askOrbit, versionReference } from '../lib/orbitContext'
import { frameHtmlReady } from '../lib/pages'
import { agentDisplayName } from '../lib/roleDisplayName'
import { canEditSelection, useStore } from '../lib/store'
import { noteTheirSave } from '../lib/theirSaves'
import { loadFramePages } from '../lib/ws'
import { timeAgo } from '../lib/time'
import { FrameHistoryPreview, type HistoryView } from './FrameHistoryPreview'
import { AgentIcon } from './AgentIcon'
import { useReplyDraft } from './chatReply'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import { CheckIcon, LockIcon, SparkIcon } from './ui/icons'
import { Kbd } from './ui/kbd'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'

interface HistoryProps {
  frame: Pick<Frame, 'id'>
  onClose: () => void
  /** Pin both ends of a chat restore. A later Current can be compared but never adopted as the target. */
  review?: { id: string; change: OrbitFrameChange }
}

/** Only the selected revision needs its document. Keep the list and the live design
 *  in place while stepping through older directions, including after a failed read. */
export function FrameHistoryModal({ frame, onClose, review }: HistoryProps) {
  const live = useStore((s) => s.canvas?.frames.find((f) => f.id === frame.id))
  const t = useT()
  if (!live)
    return (
      <Modal onClose={onClose}>
        <ModalTitle>{t('panels.protoScreenGone')}</ModalTitle>
      </Modal>
    )
  return <History key={live.id} frame={live} onClose={onClose} review={review} />
}

function History({ frame, onClose, review }: HistoryProps & { frame: Frame }) {
  const t = useT()
  const [versions, setVersions] = useState<FrameVersionInfo[] | null>(null)
  const [listAttempt, setListAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState(0)
  const [mode, setMode] = useState<HistoryView>(review ? 'compare' : 'single')
  const [reviewedAt, setReviewedAt] = useState(frame.updatedAt)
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
  const pinned = review?.change
  const outdated = pinned && (pinned.interrupted || pinned.updatedAt !== frame.updatedAt)
  const [conflict, setConflict] = useState(false)
  const selectedVersion = versions?.[selected - 1]
  const { loaded, retry } = useVersion(frame.id, pinned ? (pinned.beforeId ?? undefined) : selectedVersion?.id)
  const picked = pinned ? loaded : selectedVersion
  const label = pinned
    ? t('panels.orbitBefore')
    : picked
      ? 'v' + ((versions?.length ?? 0) - selected + 1)
      : t('panels.historyCurrent')
  const current = useComposedFrame(ready ? frame.html : '')
  const canRestore = !outdated && !conflict && canEdit && !frame.locked && !saving && ready && !!loaded

  useEffect(() => {
    let alive = true
    if (pinned) {
      loadFramePages([frame.id]).catch(() => alive && setFailed(true))
      return () => {
        alive = false
      }
    }
    api
      .frameVersions(frame.id)
      .then((list) => alive && setVersions(list))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [frame.id, listAttempt, pinned])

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
    setMode('compare')
    if (pinned) return setConflict(true)
    setReviewedAt(useStore.getState().canvas?.frames.find((f) => f.id === frame.id)?.updatedAt ?? frame.updatedAt)
    setError(t('panels.historyChanged'))
  }

  async function restore() {
    // A room event and a confirmation can arrive in the same turn, before
    // React has rendered the new permissions, stream or document.
    const live = useStore.getState()
    const target = live.canvas?.frames.find((f) => f.id === frame.id)
    if (
      !picked ||
      !canRestore ||
      !target ||
      live.canvas?.id !== frame.canvasId ||
      !canEditSelection(live) ||
      target.locked ||
      live.streams[frame.id] ||
      !frameHtmlReady(live, frame.id) ||
      useFrameSaves.getState().pending[frame.id] ||
      (pinned && confirmAt !== pinned.updatedAt) ||
      confirmAt !== target.updatedAt
    )
      return changed()
    const mutation = beginMutation(frame.canvasId)
    setBusy(true)
    setError(undefined)
    try {
      const { frame: after, replaced } = await mutation.track(
        api.restoreFrameVersion(frame.id, picked.id, confirmAt, review?.id),
      )
      if (!mutation.current()) return
      const state = useStore.getState()
      const latest = state.canvas?.frames.find((f) => f.id === frame.id)
      if (latest && latest.updatedAt <= after.updatedAt) {
        recordRestore(after, replaced)
        state.upsertFrame(after)
        state.pushNotice(t('panels.historyRestored', { name: after.name, when: timeAgo(picked.savedAt) }))
      } else if (latest) state.pushNotice(t('panels.historySuperseded'))
      onClose()
    } catch (err) {
      if (!mutation.current()) return
      if (err instanceof ApiError && err.status === 409) {
        // The HTTP conflict can beat its room event. Show the design that
        // actually won, without reviving a deletion or rewinding a later edit.
        const remote = frameConflict(err)
        const state = useStore.getState()
        const local = state.canvas?.frames.find((f) => f.id === frame.id)
        if (
          remote?.id === frame.id &&
          remote.canvasId === frame.canvasId &&
          typeof remote.html === 'string' &&
          local &&
          remote.updatedAt > local.updatedAt &&
          !state.streams[frame.id] &&
          !useFrameSaves.getState().pending[frame.id]
        ) {
          noteTheirSave(remote)
          state.upsertFrame(remote)
        }
        changed()
      } else setError(errorMessage(err, t('panels.historyRestoreFailed')))
      setBusy(false)
    }
  }

  return (
    <Modal
      size="xl"
      className="flex h-[calc(var(--app-height)-32px)] sm:h-[min(840px,calc(var(--app-height)-32px))] sm:max-h-[calc(var(--app-height)-32px)] max-w-[min(1280px,calc(100vw-24px))] flex-col gap-4 max-sm:gap-3 max-sm:p-4"
      onClose={() => {
        if (!busy && confirmAt === undefined) onClose()
      }}
      showClose={!busy}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      onKeyDown={(e) => {
        if (confirmAt !== undefined || busy || !versions || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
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
        {!pinned && (
          <Versions
            frame={frame}
            versions={versions ?? []}
            selected={selected}
            disabled={busy}
            select={(index) => {
              setError(undefined)
              setReviewedAt(frame.updatedAt)
              setSelected(index)
            }}
          />
        )}
        <FrameHistoryPreview
          title={pinned || picked ? label : undefined}
          selected={loaded}
          current={ready ? { html: current.html, width: frame.width, height: frame.height } : undefined}
          mode={mode}
          setMode={setMode}
          retry={retry}
        />
      </div>
      {(outdated || conflict) && (
        <p role="status" className="text-body text-ink-soft">
          {t('panels.orbitConflict')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-body text-accent-ink">
          {error}
        </p>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-2 text-body text-ink-soft empty:hidden sm:min-h-10">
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
        {!pinned && !failed && !versions && t('common.loading')}
        {versions && versions.length > 0 && (
          <span className="flex items-center gap-1.5 max-sm:hidden">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t('panels.historyStep')}
          </span>
        )}
        {!picked &&
          versions &&
          (versions.length === 0 ? (
            t('panels.historyEmpty')
          ) : (
            <Button variant="ghost" onClick={() => onClose()} className="ml-auto">
              {t('common.close')}
            </Button>
          ))}
        {picked && canEdit && (
          <>
            {frame.locked && (
              <span className="flex items-center gap-1.5">
                <LockIcon size="rail" />
                {t('inspector.locked')}
              </span>
            )}
            <div className="ml-auto flex flex-wrap justify-end gap-2">
              {!pinned && !frame.demo && !reply && (
                <Button className="phone:h-10 max-sm:px-2" disabled={!loaded || busy || sending} onClick={reference}>
                  <SparkIcon size="rail" className="max-sm:hidden" />
                  {t('panels.historyReference')}
                </Button>
              )}
              <Button
                variant="primary"
                className="phone:h-10 max-sm:px-2"
                disabled={!canRestore || busy}
                onClick={() => {
                  if (reviewedAt !== frame.updatedAt) return changed()
                  setConfirmAt(pinned?.updatedAt ?? frame.updatedAt)
                }}
              >
                {busy ? t('panels.memoryRestoring') : t('panels.historyRestore')}
              </Button>
            </div>
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmAt !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirmAt(undefined)
        }}
        title={pinned ? t('panels.orbitRestore') : t('panels.historyConfirm', { version: label })}
        description={
          picked && (
            <>
              <span className="mb-2 block wrap-anywhere text-body font-medium text-ink">
                {picked.savedByKind === 'user' ? picked.savedBy : agentDisplayName(picked.savedBy)}
                {' · '}
                {new Date(picked.savedAt).toLocaleString(getLocale())}
                {' · '}
                {Math.round(picked.width)}×{Math.round(picked.height)}
              </span>
              {t('panels.historyConfirmHint')}
            </>
          )
        }
        confirmLabel={t('panels.memoryRestore')}
        onConfirm={() => void restore()}
      />
    </Modal>
  )
}

// A restore replaces a whole design. Use the existing guarded step so
// undo and redo respect subsequent saves by other people on this frame.
function recordRestore(frame: Frame, replaced: Pick<Frame, 'html' | 'width' | 'height'>) {
  const { id, canvasId, html, width, height, updatedAt } = frame
  if (html === replaced.html && width === replaced.width && height === replaced.height) return
  push({
    type: 'transfer',
    canvasId,
    guarded: true,
    entries: [
      {
        type: 'update',
        frameId: id,
        version: updatedAt,
        at: Date.now(),
        before: { html: replaced.html, width: replaced.width, height: replaced.height },
        after: { html, width, height },
      },
    ],
  })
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
            className="w-[46%] shrink-0 rounded-control px-3 py-2.5 max-sm:px-2 max-sm:py-1.5 text-body hover:bg-sub aria-selected:bg-paper-deep sm:w-full"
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
            <span className="mt-0.5 block truncate text-caption tabular-nums text-ink-soft">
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
