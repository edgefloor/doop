import { DEFAULT_ROLE_NAME } from '../../shared/agents'
import { harnessName, type RunnerPick } from '../../shared/agentRunner'
import type { AgentTask, TaskFeedback } from '../../shared/types'

/** One exchange in the chat: what a person asked and how the agent answered. */
export interface ChatTurn {
  id: string
  /** The original composer card, also for follow-ups. */
  taskId: string
  taskText: string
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
  /** the model the answer ran on */
  ranOn?: string
  state: 'queued' | 'working' | 'done' | 'failed'
  failureReason?: string
}

// Keep named specialists. The default role is displayed as Orbit only for Orbit runs.
function speaker(role: string, runner?: RunnerPick) {
  return role === DEFAULT_ROLE_NAME ? (harnessName(runner?.provider) ?? role) : role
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
      taskId: task.id,
      taskText: task.status,
      canReply,
      at: task.startedAt,
      from: task.queuedBy ?? '',
      mine,
      text: task.status,
      agentName: speaker(task.agentName, task.runner),
      ...(task.reply ? { reply: task.reply } : {}),
      ...(task.ranOn ? { ranOn: task.ranOn } : {}),
      state: task.failedAt ? 'failed' : task.endedAt ? 'done' : task.agentName ? 'working' : 'queued',
      ...(task.failureReason ? { failureReason: task.failureReason } : {}),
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
      ...(fb.reply ? { reply: fb.reply } : {}),
      ...(fb.ranOn ? { ranOn: fb.ranOn } : {}),
      state: fb.failedAt ? 'failed' : fb.completedAt ? 'done' : fb.claimedBy ? 'working' : 'queued',
      ...(fb.failureReason ? { failureReason: fb.failureReason } : {}),
    })
  }
  return turns.sort((a, b) => a.at - b.at)
}

/** Every turn as one string, so the chat can tell it grew or an answer landed. */
export function chatTurnsKey(turns: ChatTurn[]): string {
  return turns.map((t) => `${t.id}:${t.state}:${t.reply?.length ?? 0}`).join('|')
}
