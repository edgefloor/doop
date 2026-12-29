import { nanoid } from 'nanoid'
import { create } from 'zustand'
import type { TaskFeedback } from '../../shared/types'
import { api, ApiError } from '../lib/api'
import { authClient } from '../lib/auth'
import { chatTurns, type ChatTurn } from '../lib/agentChat'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { t } from '../lib/i18n'
import { isResidentLimit } from './TeamAllowance'

interface ReplyDraft {
  canvasId: string
  workspaceId?: string
  userId: string
  taskId: string
  turnId: string
  orbitAttempt?: string
  requestId?: string
  prompt: string
  fromComposer: boolean
  focus: boolean
  text: string
  busy: boolean
  error?: string
}

/* The panel unmounts on a tab switch. Keep a pending reply and its outcome
   together, independent of the ordinary composer's text, scope and files. */
const useReply = create<{ draft: ReplyDraft | null; retrying: boolean }>(() => ({ draft: null, retrying: false }))

function belongsTo(draft: ReplyDraft, canvasId?: string, workspaceId?: string, userId?: string) {
  return draft.canvasId === canvasId && draft.workspaceId === workspaceId && draft.userId === userId
}

export function useReplyDraft(canvasId: string) {
  const userId = authClient.useSession().data?.user.id
  const workspaceId = useStore((s) => s.canvas?.workspaceId)
  return useReply(({ draft }) => (draft && belongsTo(draft, canvasId, workspaceId, userId) ? draft : null))
}

// Chat only needs the availability of its buttons, not each draft keystroke.
export function useReplyDisabled(userId: string | undefined) {
  const canvasId = useStore((s) => s.canvas?.id)
  const workspaceId = useStore((s) => s.canvas?.workspaceId)
  const sending = useStore((s) => s.composerSend?.status === 'busy')
  const blocked = useReply(
    ({ draft, retrying }) => retrying || (!!draft && (draft.busy || belongsTo(draft, canvasId, workspaceId, userId))),
  )
  return sending || blocked
}

export function startReply(turn: ChatTurn, userId: string, focus: boolean, source: 'chat' | 'composer' = 'chat') {
  const state = useStore.getState()
  const { canvas } = state
  const { draft, retrying } = useReply.getState()
  if (
    !canvas ||
    !canEditOpenCanvas(state) ||
    (!turn.canReply && !turn.orbitAttempt) ||
    retrying ||
    state.composerSend?.status === 'busy'
  )
    return
  if (draft && (draft.busy || belongsTo(draft, canvas.id, canvas.workspaceId, userId))) return
  // Continue moves a plain draft into this thread. Reply in the transcript
  // always starts separately so a different task keeps its text and files.
  const fromComposer = source === 'composer'
  const text = fromComposer ? (state.composerDrafts[canvas.id] ?? '') : ''
  if (fromComposer) state.setComposerDraft(canvas.id, '')
  useReply.setState({
    draft: {
      canvasId: canvas.id,
      workspaceId: canvas.workspaceId,
      userId,
      taskId: turn.taskId,
      turnId: turn.id,
      ...(turn.orbitAttempt && { orbitAttempt: turn.orbitAttempt, requestId: nanoid() }),
      prompt: turn.taskText,
      focus,
      fromComposer,
      text,
      busy: false,
    },
  })
}

export function editReply(draft: ReplyDraft, text: string) {
  if (!draft.busy && useReply.getState().draft === draft)
    useReply.setState({ draft: { ...draft, text, error: undefined } })
}

export function cancelReply(draft: ReplyDraft, focus: boolean) {
  if (draft.busy || useReply.getState().draft !== draft) return
  if (draft.fromComposer) useStore.getState().setComposerDraft(draft.canvasId, draft.text)
  useReply.setState({ draft: null })
  if (focus) useStore.getState().requestComposerFocus()
}

// Feedback can arrive over the socket before its HTTP response. Only fill
// a missing turn, or replace the exact failure that was retried.
function acceptFeedback(result: unknown, taskId: string, canvasId: string, failed?: TaskFeedback) {
  const s = useStore.getState()
  const feedback = result as TaskFeedback | undefined
  if (s.canvas?.id !== canvasId || feedback?.canvasId !== canvasId || feedback.taskId !== taskId || !feedback.id) return
  if (failed && feedback.id !== failed.id) return
  if (s.feedback.find((item) => item.id === feedback.id) === failed) s.upsertFeedback(feedback)
}

export async function sendReply(draft: ReplyDraft) {
  const text = draft.text.trim()
  if (!text || draft.busy || useReply.getState().draft !== draft) return
  const s = useStore.getState()
  const turn = chatTurns(s.tasks, s.feedback, draft.userId).find((item) => item.id === draft.turnId)
  if (
    !canEditOpenCanvas(s) ||
    s.canvas?.id !== draft.canvasId ||
    s.canvas.workspaceId !== draft.workspaceId ||
    !turn ||
    (draft.orbitAttempt ? turn.orbitAttempt !== draft.orbitAttempt : !turn.canReply) ||
    turn.taskId !== draft.taskId
  ) {
    useReply.setState({ draft: { ...draft, error: t('panels.chatUnavailable') } })
    return
  }
  useReply.setState({ draft: { ...draft, busy: true, error: undefined } })
  try {
    if (draft.orbitAttempt) await api.steerOrbit(draft.canvasId, draft.orbitAttempt, draft.requestId!, text)
    else {
      const result = await api.sendTaskFeedback(draft.taskId, text)
      acceptFeedback(result, draft.taskId, draft.canvasId)
    }
    useReply.setState({ draft: null })
    const current = useStore.getState()
    if (current.canvas?.id === draft.canvasId && (!current.agentsOpen || current.panelTab !== 'tasks'))
      s.pushNotice(t('panels.chatSent'))
  } catch (err) {
    if (isResidentLimit(err)) {
      useReply.setState({ draft })
      s.setLimitWall(true)
    } else {
      const error =
        err instanceof ApiError && err.status === 404 ? t('panels.chatUnavailable') : t('panels.promptSendFailed')
      useReply.setState({ draft: { ...draft, error } })
    }
  } finally {
    s.allowanceChanged()
  }
}

export async function retryReply(turn: ChatTurn, userId: string) {
  const s = useStore.getState()
  const { draft, retrying } = useReply.getState()
  const failed = s.feedback.find((f) => f.id === turn.id)
  if (retrying || draft?.busy || !canEditOpenCanvas(s) || !failed?.failedAt || failed.canvasId !== s.canvas?.id) return
  if (!chatTurns(s.tasks, [failed], userId).some((item) => item.id === turn.id && item.canRetry)) return
  useReply.setState({ retrying: true })
  try {
    const result = await api.retryTaskFeedback(turn.id)
    acceptFeedback(result, turn.taskId, failed.canvasId, failed)
  } catch (err) {
    if (isResidentLimit(err)) s.setLimitWall(true)
    else s.pushNotice(t('panels.promptSendFailed'))
  } finally {
    useReply.setState({ retrying: false })
    s.allowanceChanged()
  }
}
