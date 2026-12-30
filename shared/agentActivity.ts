import { agentDisplayName, DEFAULT_ROLE_NAME } from './agents.ts'
import type { AgentTask, TaskFeedback } from './types.ts'
import { taskAgentKey } from './agentIdentity.ts'

// Matches AgentActivityState.replyTasks in the app. A claimed reply can
// outlive the card it answers. External delivery alone isn't a running job.
export function replyActivity(item: TaskFeedback): AgentTask | undefined {
  if (!item.claimedByResident && !item.orbitAttempt && !item.orbitActivity) return
  if (
    !item.orbitAttempt &&
    item.completedAt == null &&
    item.failedAt == null &&
    !(item.claimedByResident && item.deliveredAt != null)
  )
    return
  const startedAt = item.deliveredAt ?? item.at
  return {
    id: item.id,
    agentName: item.claimedBy ?? DEFAULT_ROLE_NAME,
    color: '',
    status: item.completedAt == null ? 'Working on a reply' : 'Finished',
    startedAt,
    runStartedAt: startedAt,
    endedAt: item.completedAt,
    failedAt: item.failedAt,
    queuedBy: item.from,
    orbitAttempt: item.orbitAttempt,
    orbitActivity: item.orbitActivity,
  }
}

function operations(task: AgentTask) {
  return (
    task.orbitActivity
      ?.filter((step) => step.kind === 'status' && !step.previous && step.text.trim())
      .map((step) => step.text) ?? []
  )
}

// Cards and replies keep prompts and free-form error details inside chat.
function currentStatus(task: AgentTask, steps: string[]) {
  const card = task.queuedBy != null
  if (task.failedAt != null) return card ? 'Failed' : (task.failureReason ?? task.status)
  if (task.endedAt != null) return card ? 'Finished' : task.status
  if (!task.agentName) return card ? 'Queued' : task.status
  return steps.at(-1) ?? (card ? 'Working' : task.status)
}

/** Wire format shared with AgentActivityState in the iOS app/widget. Under APNs' 4 KB limit. */
export function agentActivityState(canvasName: string, tasks: AgentTask[]) {
  const sorted = [...tasks].sort((a, b) => b.startedAt - a.startedAt)
  const unfinished = sorted.filter((t) => t.endedAt == null && t.failedAt == null)
  const running = unfinished.filter((t) => !!t.agentName)
  const task = running.find((t) => t.orbitAttempt) ?? running[0] ?? unfinished[0] ?? sorted[0]
  if (!task) return null
  const phase = running.length
    ? 'working'
    : unfinished.length
      ? 'queued'
      : task.failedAt != null
        ? 'failed'
        : 'finished'
  const run = runOf(task, sorted)
  const statuses = operations(task)
  const history = statuses.length
    ? statuses.slice(-1 - RECENT_STEPS, -1)
    : run
        .slice(1, 1 + RECENT_STEPS)
        .reverse()
        .map((t) => t.status)
  const count = task.pipeline?.length ?? 0
  const step = task.stage ?? 0
  const pipeline = count > 0 && step >= 0 && step < count
  return {
    canvasName: [...canvasName].slice(0, 80).join(''),
    agentName: [...agentDisplayName(task.agentName || DEFAULT_ROLE_NAME)].slice(0, 60).join(''),
    status: [...currentStatus(task, statuses)].slice(0, 200).join(''),
    phase,
    activeCount: running.length,
    startedAt: (task.runStartedAt ?? run[run.length - 1]!.startedAt) / 1000,
    steps: history.map((text) => [...text].slice(0, 80).join('')),
    ...(pipeline ? { stage: step + 1, stageCount: count } : {}),
  }
}

/** Finished steps the Live Activity keeps above the current one. */
const RECENT_STEPS = 2
/** A status handoff closes the old task and opens the next within the same call. */
const HANDOFF_MS = 5_000

/** The task and the earlier statuses the same agent posted back to back,
 *  newest first: each set_status closes the previous task as it opens the
 *  next, so a run is a chain of tasks that end where the next one starts. */
function runOf(task: AgentTask, sorted: AgentTask[]): AgentTask[] {
  const run = [task]
  for (const earlier of sorted.slice(sorted.indexOf(task) + 1)) {
    const next = run[run.length - 1]!
    if (taskAgentKey(earlier) !== taskAgentKey(task) || earlier.owner !== task.owner) continue
    if (earlier.queuedBy != null || earlier.failedAt != null || earlier.endedAt == null) break
    if (Math.abs(next.startedAt - earlier.endedAt) > HANDOFF_MS) break
    run.push(earlier)
  }
  return run
}

/** Dashboard status only; omit task prompts, ownership metadata, and completed history. */
export function activeAgentTasks(tasks: AgentTask[]) {
  return tasks
    .filter((task) => task.endedAt == null && task.failedAt == null)
    .map((task) => ({
      id: task.id,
      agentName: task.agentName,
      status: currentStatus(task, operations(task)),
      startedAt: task.startedAt,
      pipeline: task.pipeline,
      stage: task.stage,
    }))
}
