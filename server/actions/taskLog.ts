import { detached, recordUndo, transaction } from '../journal.ts'
import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import type { AgentTask, TaskFeedback } from '../../shared/types.ts'
import { replyActivity } from '../../shared/agentActivity.ts'
import { db } from '../db/index.ts'
import { tasks as taskTable } from '../db/schema.ts'
import { inRowOrder } from '../db/writes/rowQueue.ts'
import { mustSave } from '../notSaved.ts'
import { broadcast, edit, stored, prepend, dropKey } from './effects.ts'

/** Canvases with an unfinished task, in the table or in memory: what a Live Activity follows. */
export async function canvasesWithOpenTasks(): Promise<Set<string>> {
  const open = await persist.canvasesWithOpenTasks()
  for (const [canvasId, list] of taskLog)
    if (list.some((t) => t.endedAt == null && t.failedAt == null)) open.add(canvasId)
  for (const [canvasId, items] of feedbackLog)
    if (items.some((item) => item.completedAt == null && item.failedAt == null && replyActivity(item)))
      open.add(canvasId)
  return open
}

/* ------------------------------------------------------------------ */
/* Agent tasks: every set_status becomes a task entry, so the client   */
/* can show a per-agent history of work (à la Cursor's agent panel),   */
/* not just the current status. A new status completes the previous.   */
/* ------------------------------------------------------------------ */

const taskLog = new Map<string, AgentTask[]>() // canvasId -> tasks (newest first)

/* Actions load a canvas's logs through onTasks before using the synchronous helpers.
   Card and feedback changes wait for storage before publication. Active runs hold the
   objects until their canvas goes idle and evictTasks drops its logs. */

/** canvases whose tasks and feedback are in memory -> when something last asked for them */
const tasksUsed = new Map<string, number>()
const tasksReading = new Map<string, Promise<void>>()

/** The canvas's tasks and feedback in memory: read from the database the first time, shared
 *  by concurrent calls, kept until the canvas is left alone. Undefined when they are in memory
 *  already (which counts as asking for them), for a caller that goes on at once when it can. */
export function tasksGate(canvasId: string): Promise<void> | undefined {
  if (tasksUsed.has(canvasId)) {
    tasksUsed.set(canvasId, Date.now())
    return undefined
  }
  if (!store.getCanvas(canvasId)) return undefined
  let reading = tasksReading.get(canvasId)
  if (!reading) {
    reading = persist
      .readTasks(canvasId)
      .then((read) => {
        if (!tasksUsed.has(canvasId) && store.getCanvas(canvasId)) takeTasks(canvasId, read)
      })
      .finally(() => tasksReading.delete(canvasId))
    tasksReading.set(canvasId, reading)
  }
  return reading
}

function loadTasks(canvasId: string): Promise<void> {
  return tasksGate(canvasId) ?? Promise.resolve()
}

/** The tasks and feedback read for a canvas, joined to what memory gained meanwhile (a card
 *  queued, a status posted before the read came back): those records stay the same objects,
 *  since runs hold on to the cards they claimed, and the lists stay the same arrays. */
function takeTasks(canvasId: string, read: { tasks: AgentTask[]; feedback: TaskFeedback[] }) {
  const join = <T extends { id: string }>(log: Map<string, T[]>, stored: T[], at: (record: T) => number) => {
    const list = log.get(canvasId) ?? []
    const ids = new Set(list.map((record) => record.id))
    const joined = [...list, ...stored.filter((record) => !ids.has(record.id))].sort((a, b) => at(b) - at(a))
    list.length = 0
    list.push(...joined)
    log.set(canvasId, list)
    return list
  }
  trimTaskLog(join(taskLog, read.tasks, (task) => task.startedAt))
  join(feedbackLog, read.feedback, (feedback) => feedback.at).splice(FEEDBACK_LOG_CAP)
  tasksUsed.set(canvasId, Date.now())
}

/** Drop the tasks and feedback of canvases `idle` passes (nobody has asked for them for a
 *  while and nothing has the canvas open), unless one of their writes has not landed. One given
 *  up is saved again from memory, which is its only copy, and the canvas waits for it. */
export function evictTasks(idle: (canvasId: string, usedAt: number) => boolean) {
  for (const [canvasId, usedAt] of tasksUsed) {
    /* a canvas deleted, or dropped from memory, lets its tasks go */
    const open = !!store.canvasIfLoaded(canvasId)
    if (open && !idle(canvasId, usedAt)) continue
    if (open && persist.taskWritesPending(canvasId)) {
      const lost = persist.lostTaskWrites(canvasId)
      for (const task of tasksNow(canvasId))
        if (lost.tasks.includes(task.id)) {
          if (task.queuedBy) persist.saveCardFrames(canvasId, task)
          else persist.saveTask(canvasId, task)
        }
      for (const feedback of feedbackNow(canvasId))
        if (lost.feedback.includes(feedback.id)) persist.saveFeedback(feedback)
      continue
    }
    taskLog.delete(canvasId)
    feedbackLog.delete(canvasId)
    tasksUsed.delete(canvasId)
  }
}

/** How many canvases have their tasks in memory, for `/healthz/store`. */
export function tasksInMemory(): number {
  return tasksUsed.size
}

/** A canvas's tasks, newest first, as memory holds them (`loadTasks` first). */
export function tasksNow(canvasId: string): AgentTask[] {
  return taskLog.get(canvasId) ?? []
}

/** A canvas's tasks when they are in memory, else undefined. */
function tasksIfLoaded(canvasId: string): AgentTask[] | undefined {
  return tasksUsed.has(canvasId) ? tasksNow(canvasId) : undefined
}

/** An agent that worked on a canvas: the user whose token it connected under, and when it last
 *  started a task there. */
export interface CanvasAgent {
  name: string
  owner: string | undefined
  lastAt: number
}

/** For the home list, per canvas: the agents that worked on it among its newest tasks, most
 *  recent first, and its tasks that include every unfinished one. From memory for an open
 *  canvas, from the table for the others, which stay closed. */
export async function agentWorkOf(
  canvasIds: readonly string[],
): Promise<Map<string, { agents: CanvasAgent[]; active: AgentTask[] }>> {
  const work = new Map<string, { agents: CanvasAgent[]; active: AgentTask[] }>()
  const closed = canvasIds.filter((id) => !tasksUsed.has(id))
  const stored = await persist.readTaskSummaries(closed)
  for (const id of closed) work.set(id, { agents: [], active: stored.open.get(id) ?? [] })
  for (const { canvasId, ...agent } of stored.agents.sort((a, b) => b.lastAt - a.lastAt)) {
    const agents = work.get(canvasId)?.agents
    if (agents && !agents.some((seen) => seen.name === agent.name)) agents.push(agent)
  }
  for (const id of canvasIds) {
    const tasks = tasksIfLoaded(id)
    if (!tasks) continue
    const agents: CanvasAgent[] = []
    for (const task of tasks) {
      /* unclaimed board cards have no agent yet */
      if (task.agentName && !agents.some((seen) => seen.name === task.agentName))
        agents.push({ name: task.agentName, owner: task.owner, lastAt: task.startedAt })
    }
    work.set(id, { agents, active: activityTasks(tasks, feedbackNow(id)) })
  }
  return work
}

function activityTasks(tasks: AgentTask[], feedback: TaskFeedback[]) {
  const replies = feedback.flatMap((item) => replyActivity(item) ?? [])
  return replies.length ? [...tasks, ...replies] : tasks
}

/** Display only. Never put the projected replies back into the board or open a canvas for a push. */
export async function activityTasksOf(canvasId: string): Promise<AgentTask[]> {
  const loaded = tasksIfLoaded(canvasId)
  if (loaded) return activityTasks(loaded, feedbackNow(canvasId))
  const { tasks, feedback } = await persist.readTasks(canvasId)
  return activityTasks(tasks, feedback)
}

/* ------------------------------------------------------------------ */
/* Task feedback: humans reply to a task in the UI; the text is        */
/* delivered to the agent inside its NEXT MCP tool result (MCP is      */
/* pull-based — the result-nudge layer is our channel into the agent). */
/* ------------------------------------------------------------------ */

const feedbackLog = new Map<string, TaskFeedback[]>() // canvasId -> entries (newest first)
const FEEDBACK_LOG_CAP = 100

/** A canvas's feedback, newest first, as memory holds it (`loadTasks` first). */
export function feedbackNow(canvasId: string): TaskFeedback[] {
  return feedbackLog.get(canvasId) ?? []
}

/** Put new cards at the head of the canvas's task log (the last given ends up first) and
 *  trim it; undone, the log holds what it held before, in the list it already was. */
export function enqueueCards(canvasId: string, cards: AgentTask[]) {
  const had = taskLog.has(canvasId)
  const list = taskLog.get(canvasId) ?? []
  const before = [...list]
  for (const card of cards) list.unshift(card)
  taskLog.set(canvasId, trimTaskLog(list))
  recordUndo(() => {
    list.length = 0
    list.push(...before)
    if (!had && taskLog.get(canvasId) === list) taskLog.delete(canvasId)
  })
}

const TASK_LOG_CAP = 100

/** Keep the task log at its cap without losing open work: the oldest FINISHED
 *  tasks go first, so a bulk import can never push a queued, claimed or
 *  failed card off the board. Open cards past the cap are kept as well. */
export function trimTaskLog(list: AgentTask[]): AgentTask[] {
  if (list.length <= TASK_LOG_CAP) return list
  const isOpen = (t: AgentTask) => !!t.queuedBy && !t.endedAt
  let room = TASK_LOG_CAP - list.filter(isOpen).length
  const kept: AgentTask[] = []
  for (const t of list) {
    if (isOpen(t)) kept.push(t)
    else if (room > 0) {
      kept.push(t)
      room--
    }
  }
  list.length = 0
  list.push(...kept)
  return list
}

/* ------------------------------------------------------------------ */
/* The way in from outside this module: every read and change of a     */
/* canvas's tasks and feedback first has them in memory (`loadTasks`), */
/* so a caller cannot see an empty board because nothing loaded it.    */
/* ------------------------------------------------------------------ */

/** `run` once the canvas's tasks and feedback are in memory, the canvas opened first when it is
 *  not (a job or a timer that names a canvas left idle: store.open). */
export function onTasks<A extends unknown[], R>(run: (canvasId: string, ...args: A) => R | Promise<R>) {
  return async (canvasId: string, ...args: A): Promise<R> => {
    if (!store.canvasIfLoaded(canvasId)) await store.open(canvasId)
    await loadTasks(canvasId)
    return run(canvasId, ...args)
  }
}

/** Serialize planning through publication on one canvas. Register only after loading
 *  (readTasks itself waits for pending writes). A durable change commits independently
 *  of the surrounding HTTP/tool journal, which cannot roll back a stored row. */
export function onWork<A extends unknown[], R>(run: (canvasId: string, ...args: A) => Promise<R>) {
  return onTasks((canvasId, ...args: A) => {
    if (!db) return run(canvasId, ...args)
    return inRowOrder(taskTable, `work:${canvasId}`, canvasId, () =>
      detached(() => transaction(() => run(canvasId, ...args))),
    )
  })
}

/** Another process can take a row after the canvas opens. Refresh just the
 *  stale entries so they don't keep winning the next-work scan and starving
 *  the rest of the queue. Only the winner publishes a claim. */
export function claimedWork<T extends { id: string }>(
  log: T[],
  pending: T[],
  { won, changed }: { won: Set<string>; changed: T[] },
): T[] {
  return pending.filter((item) => {
    if (won.has(item.id)) return true
    const index = log.indexOf(item)
    const current = changed.find((row) => row.id === item.id)
    if (index !== -1) log.splice(index, 1, ...(current ? [current] : []))
    return false
  })
}

/** Only patch the fields this operation owns. Keep the very same object for the
 *  active run, its host grant and its recovery state. */
export async function changeWork(canvasId: string, changes: persist.WorkChange[]) {
  if (!changes.length) return
  if (db) await mustSave('db.updateWork', persist.updateWork(canvasId, changes))
  for (const change of changes) {
    const item = edit('card' in change ? change.card : change.feedback)
    Object.assign(item, change.patch)
    for (const [key, value] of Object.entries(change.patch)) if (value === undefined) Reflect.deleteProperty(item, key)
    if ('card' in change) {
      if (!db) stored.saveTask(canvasId, change.card)
      broadcast(canvasId, { type: 'task', task: change.card })
    } else {
      if (!db) stored.saveFeedback(change.feedback)
      broadcast(canvasId, { type: 'feedback', feedback: change.feedback })
    }
  }
}

/** A canvas's tasks, newest first. */
export const tasks = onTasks(tasksNow)
/** A canvas's feedback, newest first. */
export const feedback = onTasks(feedbackNow)
/** One of a canvas's tasks, by id. */
export const task = onTasks((canvasId: string, taskId: string) => tasksNow(canvasId).find((t) => t.id === taskId))

export function hydrateTaskLogs(
  data: {
    tasks?: Map<string, AgentTask[]>
    feedback?: Map<string, TaskFeedback[]>
  },
  now: number,
) {
  for (const [canvasId, list] of data.tasks ?? []) {
    taskLog.set(canvasId, list)
    tasksUsed.set(canvasId, now)
  }
  for (const [canvasId, list] of data.feedback ?? []) {
    feedbackLog.set(canvasId, list)
    tasksUsed.set(canvasId, now)
  }
}

export function dropTaskLogs(canvasId: string) {
  dropKey(taskLog, canvasId)
  dropKey(feedbackLog, canvasId)
}

export function prependTask(canvasId: string, task: AgentTask) {
  prepend(taskLog, canvasId, task)
}

export function prependFeedback(canvasId: string, feedback: TaskFeedback) {
  prepend(feedbackLog, canvasId, feedback)
}
