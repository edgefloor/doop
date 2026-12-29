import { create } from 'zustand'
import type { AgentTask } from '../../shared/types'
import { readCanvasLayout } from '../hooks/use-mobile'
import { flyToNextFrame } from '../lib/composerFlight'
import { api, ApiError } from '../lib/api'
import { useT } from '../lib/i18n'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { isResidentLimit } from './TeamAllowance'
import { Button } from './ui/button'

export function visitTaskFrame(frameId: string) {
  const s = useStore.getState()
  if (!s.canvas?.frames.some((frame) => frame.id === frameId)) return
  s.select(frameId)
  s.requestFlyTo(frameId)
  if (readCanvasLayout() === 'phone') s.setAgentsOpen(false)
}

// Requests outlive the panel when changing tabs. Keep a second press from
// charging another retry, or stopping the run that just replaced it.
const usePending = create<ReadonlySet<string>>(() => new Set())

/** Any canvas editor can stop or retry a board card. Replies have a separate
 * requester check and endpoint in chatReply. */
export function CardAction({ task, promptId }: { task: AgentTask; promptId?: string }) {
  const canvasId = useStore((s) => s.canvas?.id)
  const canEdit = useStore(canEditOpenCanvas)
  const busy = usePending((pending) => pending.has(task.id))
  const t = useT()
  if (!canEdit || !canvasId || !task.queuedBy || task.endedAt) return null
  const retry = !!task.failedAt

  async function submit(id: string) {
    const s = useStore.getState()
    if (s.canvas?.id !== id || !canEditOpenCanvas(s) || !s.tasks.includes(task) || usePending.getState().has(task.id))
      return
    const workspaceId = s.canvas.workspaceId
    const here = () => {
      const current = useStore.getState()
      return current.canvas?.id === id && current.canvas.workspaceId === workspaceId && canEditOpenCanvas(current)
    }
    usePending.setState((pending) => new Set(pending).add(task.id), true)
    try {
      const result = (await (retry ? api.retryCard(id, task.id) : api.stopCard(id, task.id))) as AgentTask
      // The room may have already delivered a newer state, even a completion.
      if (!here() || result?.id !== task.id || !result.queuedBy) return
      if (useStore.getState().tasks.includes(task)) s.upsertTask(result)
      const current = useStore.getState().tasks.find((item) => item.id === task.id)
      if (retry && current && !current.kind && !current.failedAt && !current.endedAt)
        flyToNextFrame(
          id,
          task.id,
          s.canvas.frames.map((frame) => frame.id),
        )
    } catch (error) {
      if (!here() || !useStore.getState().tasks.includes(task)) return
      if (isResidentLimit(error)) s.setLimitWall(true)
      else if (retry && error instanceof ApiError && error.status === 409) s.pushNotice(t('panels.chatRetryContext'))
      else s.pushNotice(t(retry ? 'panels.chatRetryFailed' : 'panels.activityStopFailed'))
    } finally {
      usePending.setState((pending) => {
        const next = new Set(pending)
        next.delete(task.id)
        return next
      }, true)
      if (retry && here()) s.allowanceChanged()
    }
  }

  return (
    <Button
      variant={retry ? 'default' : 'ghost'}
      size={promptId ? 'sm' : 'pill'}
      className="ml-auto phone:min-h-9"
      title={retry ? undefined : t('panels.activityStopTitle')}
      aria-describedby={promptId}
      disabled={busy}
      onClick={(event) => {
        event.stopPropagation()
        // A fast response can replace Stop with Retry under a double click.
        if (event.detail <= 1) void submit(canvasId)
      }}
    >
      {t(retry ? 'panels.activityRetry' : 'panels.activityStop')}
    </Button>
  )
}
