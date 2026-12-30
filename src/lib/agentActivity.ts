import { agentKeyOf, taskAgentKey } from '../../shared/agentIdentity'
import type { AgentTask, Presence } from '../../shared/types'
import type { State } from './store'

/** Presence reports what to show on the canvas. A task may already be
 * queued before its agent has joined the room or announced a status. */
export function isActiveAgent(p: Presence) {
  return p.kind === 'agent' && !!p.status
}

export function agentPresence({ presences }: Pick<State, 'presences'>, key: string | undefined) {
  if (!key) return
  return Object.values(presences).find((p) => p.kind === 'agent' && agentKeyOf(p) === key)
}

export function isChatCard(task: AgentTask) {
  return !!task.queuedBy && !task.kind
}

export function isOpenTask(task: AgentTask) {
  return !task.endedAt && !task.failedAt
}

export function isWorkingTask(task: AgentTask) {
  return !!task.agentName && isOpenTask(task)
}

export function isWaitingRepoCard(task: AgentTask) {
  return !!task.queuedBy && !!task.kind && !task.agentName && isOpenTask(task)
}

// A prompt and an announcement from the same agent count once. Preserve
// newest-first order, including when a single agent has claimed a batch.
function summarize(tasks: AgentTask[]) {
  const agents = new Set<string>()
  const activeCards = new Map<string, AgentTask>()
  const working: AgentTask[] = []
  const finished: AgentTask[] = []
  let hasChat = false
  for (const task of tasks) {
    const chat = isChatCard(task)
    if (isWorkingTask(task)) {
      const key = taskAgentKey(task)
      agents.add(key)
      if (chat && !activeCards.has(key)) activeCards.set(key, task)
    }
    // Chat owns prompt cards. Recent tasks shows announcements and jobs,
    // including imports waiting for an external agent to connect.
    if (chat) hasChat = true
    else if (task.agentName || isWaitingRepoCard(task) || (task.kind && task.failedAt)) {
      if (isOpenTask(task)) working.push(task)
      else finished.push(task)
    }
  }
  return {
    agentCount: agents.size,
    hasChat,
    activeCards,
    working,
    finished,
    recentCount: working.length + finished.length,
  }
}

// The store replaces tasks on each update. Reuse the same snapshot across
// the rail, panel and empty-page activity while only the camera or pointers move.
const summaries = new WeakMap<AgentTask[], ReturnType<typeof summarize>>()
export function agentActivity({ tasks }: Pick<State, 'tasks'>) {
  let summary = summaries.get(tasks)
  if (!summary) {
    summary = summarize(tasks)
    summaries.set(tasks, summary)
  }
  return summary
}

// Use the original claim time across status changes and reconnects. A
// feedback item's agentKey identifies its author, not the current worker.
export function activeSince(s: Pick<State, 'tasks' | 'feedback'>, key: string) {
  return (
    agentActivity(s).activeCards.get(key)?.claimedAt ??
    s.feedback.find((item) => item.claimedByResident && item.claimedBy === key && !item.completedAt && !item.failedAt)
      ?.deliveredAt
  )
}
