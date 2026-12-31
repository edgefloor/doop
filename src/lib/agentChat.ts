import { isChatCard } from './agentActivity'
import { taskAgentKey } from '../../shared/agentIdentity'
import { DEFAULT_ROLE_NAME, roleById, AGENT_ROLES } from '../../shared/agents'
import { harnessName, type RunnerPick } from '../../shared/agentRunner'
import type { AgentTask, OrbitReview, TaskFeedback } from '../../shared/types'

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
  orbitAttempt?: string
  guidance?: AgentTask['guidance']
  activity?: AgentTask['orbitActivity']
  reviews?: (OrbitReview & { previous?: true })[]
  at: number
  /** who asked, and whether it was this account */
  from: string
  mine: boolean
  text: string
  /** the agent that answered or is answering; empty while nobody has it */
  agentName: string
  queuedFor?: string
  /** Presence identity before the role is relabelled for display. */
  agentKey?: string
  reply?: string
  savedReply?: string
  claimedAt?: number
  finishedAt?: number
  /** the model the answer ran on */
  ranOn?: string
  state: 'queued' | 'working' | 'delivered' | 'done' | 'failed'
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

function attemptHistory(work: AgentTask | TaskFeedback) {
  if (!work.orbitActivity) return {}
  const activity = work.orbitActivity.filter((entry) => entry.kind !== 'changes')
  const reviews = work.orbitActivity.flatMap((entry) =>
    entry.review ? [{ ...entry.review, previous: entry.previous }] : [],
  )
  return { activity, reviews }
}

function feedbackState(fb: TaskFeedback): ChatTurn['state'] {
  if (fb.failedAt) return 'failed'
  if (fb.completedAt) return 'done'
  // External tools acknowledge receipt only. Their next live status may
  // belong to different work, even to another agent with the same name.
  if (fb.claimedByResident === false && fb.deliveredAt) return 'delivered'
  return fb.claimedBy ? 'working' : 'queued'
}

/** The failure line that can take the place of a separate toast. */
export function chatFailureId(taskId: string) {
  return `chat-failure-${taskId}`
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
    const requested = !task.agentName && roleById(task.pipeline?.[task.stage ?? 0], AGENT_ROLES)
    const card: ChatTurn = {
      id: task.id,
      card: task,
      taskId: task.id,
      taskText: task.status,
      canReply,
      ...(mine && task.orbitAttempt && !task.failedAt && !task.endedAt && { orbitAttempt: task.orbitAttempt }),
      ...attemptHistory(task),
      ...(task.guidance && { guidance: task.guidance }),
      at: task.startedAt,
      from: task.queuedBy ?? '',
      mine,
      text: task.status,
      agentName: speaker(task.agentName, task.runner),
      ...(requested && { queuedFor: speaker(requested.name, task.runner) }),
      agentKey: taskAgentKey(task),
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
      ...(mine && fb.orbitAttempt && !fb.failedAt && !fb.completedAt && { orbitAttempt: fb.orbitAttempt }),
      ...attemptHistory(fb),
      ...(fb.guidance && { guidance: fb.guidance }),
      at: fb.at,
      from: fb.from,
      mine,
      text: fb.text,
      agentName: speaker(fb.claimedBy ?? '', fb.runner),
      ...(!fb.claimedBy && fb.targetAgent && { queuedFor: speaker(fb.targetAgent, fb.runner) }),
      // The feedback's agentKey belongs to the original author. Its
      // resident claimant can be a different role.
      agentKey: fb.claimedBy,
      claimedAt: fb.deliveredAt,
      ...outcome(fb.completedAt, fb),
      state: feedbackState(fb),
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
