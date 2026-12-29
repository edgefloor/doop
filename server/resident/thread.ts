import { isAutomationCard } from '../../shared/automations.ts'
import type { AgentTask, TaskFeedback } from '../../shared/types.ts'

export interface Thread {
  canvasId: string
  requesterId?: string
  agent: string
  provider: string
  cards: AgentTask[]
  claimed: TaskFeedback[]
  tasks: AgentTask[]
  commentCount: number
}

export function resolveThread(thread: Thread) {
  const { canvasId, requesterId, agent, cards, claimed, tasks, commentCount } = thread
  if (!requesterId || commentCount || cards.length + claimed.length !== 1) return
  const item = claimed[0]
  const task = cards[0] ?? tasks.find((t) => t.id === item?.taskId)
  if (task && (task.queuedByUserId !== requesterId || task.agentName !== agent || isAutomationCard(task))) return
  if (
    item &&
    (item.canvasId !== canvasId ||
      item.fromUserId !== requesterId ||
      item.agentName !== agent ||
      (task && (!task.endedAt || task.failedAt)))
  )
    return
  return { task, item, requesterId }
}
