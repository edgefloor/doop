import { DEFAULT_ROLE_NAME } from '../../shared/agents'
import { harnessName, type RunnerPick } from '../../shared/agentRunner'
import type { AgentTask, TaskFeedback } from '../../shared/types'

/** One exchange in the chat: what a person asked and how the agent answered. */
export interface ChatTurn {
  id: string
  /** The original composer card, also for follow-ups. */
  taskId: string
  taskText: string
  /** Present only on the original turn. Feedback has its own lifecycle and no frame log. */
  card?: AgentTask
  /** Retry of this person's feedback, never the original card. */
  canRetry?: boolean
  /** This account can continue the exchange if it can edit the canvas. */
  canReply: boolean
  at: number
  /** who asked, and whether it was this account */
  from: string
  mine: boolean
  text: string
  /** the agent that answered or is answering; empty while nobody has it */
  agentName: string
  reply?: string
  savedReply?: string
  claimedAt?: number
  finishedAt?: number
  /** the model the answer ran on */
  ranOn?: string
  state: 'queued' | 'working' | 'done' | 'failed'
  failureReason?: string
}

// Keep named specialists. The default role is displayed as Orbit only for Orbit runs.
function speaker(role: string, runner?: RunnerPick) {
  return role === DEFAULT_ROLE_NAME ? (harnessName(runner?.provider) ?? role) : role
}

// A retry or handoff leaves the last answer and model on the record. Even a
// failed run can have closing words. Only a completed turn presents an answer.
function outcome(finishedAt: number | undefined, work: AgentTask | TaskFeedback) {
  if (work.failedAt) return { finishedAt: work.failedAt, failureReason: work.failureReason, savedReply: work.reply }
  if (finishedAt) return { finishedAt, reply: work.reply, ranOn: work.ranOn }
  return {}
}

/** The failure line that can take the place of a separate toast. */
export function chatFailureId(taskId: string) {
  return `chat-failure-${taskId}`
}

/** A card the composer sent: a prompt, so a turn in the chat. */
export function isChatCard(task: AgentTask): boolean {
  return !!task.queuedBy && !task.kind
}

/** Composer cards and the feedback left on them, as chat turns oldest first.
 *  Structured cards (a repo import's sketches) are jobs, not conversation, and
 *  status tasks have no prompt, so neither is here. */
export function chatTurns(tasks: AgentTask[], feedback: TaskFeedback[], userId: string | undefined): ChatTurn[] {
  const turns: ChatTurn[] = []
  const cards = new Map<string, ChatTurn>()
  for (const task of tasks) {
    if (!isChatCard(task)) continue
    const mine = !!userId && task.queuedByUserId === userId
    const canReply = mine && !!task.endedAt && !task.failedAt
    const card: ChatTurn = {
      id: task.id,
      card: task,
      taskId: task.id,
      taskText: task.status,
      canReply,
      at: task.startedAt,
      from: task.queuedBy ?? '',
      mine,
      text: task.status,
      agentName: speaker(task.agentName, task.runner),
      claimedAt: task.claimedAt,
      ...outcome(task.endedAt, task),
      state: task.failedAt ? 'failed' : task.endedAt ? 'done' : task.agentName ? 'working' : 'queued',
    }
    cards.set(task.id, card)
    turns.push(card)
  }
  for (const fb of feedback) {
    const card = cards.get(fb.taskId)
    if (!card) continue
    const mine = !!userId && fb.fromUserId === userId
    turns.push({
      id: fb.id,
      taskId: fb.taskId,
      taskText: card.text,
      canRetry: card.canReply && mine && !!fb.failedAt,
      canReply: card.canReply && mine && !!fb.completedAt && !fb.failedAt,
      at: fb.at,
      from: fb.from,
      mine,
      text: fb.text,
      agentName: speaker(fb.claimedBy ?? '', fb.runner),
      claimedAt: fb.deliveredAt,
      ...outcome(fb.completedAt, fb),
      state: fb.failedAt ? 'failed' : fb.completedAt ? 'done' : fb.claimedBy ? 'working' : 'queued',
    })
  }
  return turns.sort((a, b) => a.at - b.at)
}

export function elapsedTime(startedAt: number): string {
  const s = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60 ? `${s % 60}s` : ''}`.trim()
  return `${Math.floor(m / 60)}h ${m % 60}m`
}
