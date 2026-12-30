import { pendingRecovery, RecoveryError, WorkspaceLost } from '../orbit/recovery.ts'
import type { WorkspaceTools } from './workspace.ts'
import { restartableRead } from './toolReads.ts'
import { resolve } from 'node:path'
import { env } from '../env.ts'
import { executionTarget, hostThread } from '../orbit/hostAccess.ts'
import { trackActivity } from '../orbit/activity.ts'
import { randomUUID } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { narrateAgent } from '../actions/tasks.ts'
import { broadcast } from '../actions/effects.ts'
import { db } from '../db/index.ts'
import { tasks, feedback } from '../db/schema.ts'
import { inRowOrder, pendingRowWrites } from '../db/writes/rowQueue.ts'
import * as persist from '../db/persist.ts'
import { store } from '../store.ts'
import { resolveThread, type Thread } from './thread.ts'
import { checkpoint, restoreCheckpoint, type Transcript } from './checkpoint.ts'
import type { OrbitTask } from './session.ts'

type Guidance = { id: string; text: string }
const active = new Map<string, { canvasId: string; user: string; add(input: Guidance): Promise<boolean> }>()

export async function steerRun(canvasId: string, attempt: string, user: string, input: Guidance) {
  const run = active.get(attempt)
  if (!run || run.canvasId !== canvasId || run.user !== user) return false
  return run.add(input)
}

export async function openRun(thread: Thread, task: OrbitTask) {
  const resolved = resolveThread(thread)
  if (!resolved) return
  const { item, task: root, requesterId: user } = resolved
  const work = item ?? root!
  const { canvasId, runState: state } = task
  const table = item ? feedback : tasks
  const where = and(
    eq(table.id, work.id),
    eq(table.canvasId, canvasId),
    isNull(table.failedAt),
    item
      ? and(isNull(feedback.completedAt), eq(feedback.deliveredAt, item.deliveredAt!))
      : and(isNull(tasks.endedAt), eq(tasks.claimedAt, root!.claimedAt!)),
  )
  const write = async (patch: {
    orbitActivity?: typeof work.orbitActivity
    orbitCheckpoint?: string
    orbitPhase?: string
    guidance?: Guidance[]
  }) => {
    if (!db) return
    const rows = await inRowOrder(table, work.id, canvasId, () =>
      db.update(table).set(patch).where(where).returning({ id: table.id }),
    )
    if (!rows.length) throw new Error('Orbit attempt no longer active')
  }
  const [row] = db
    ? await inRowOrder(table, work.id, canvasId, () =>
        db.select({ raw: table.orbitCheckpoint, phase: table.orbitPhase }).from(table).where(where),
      )
    : []
  // Grant recovery only for the boot transition, and only after restoreCheckpoint
  // verifies the operator, model, stage, canvas, root, work item and host path.
  const pendingResume = pendingRecovery.get(work)
  if (pendingResume && !row?.raw) throw new RecoveryError()
  const recovering = !!pendingResume?.automaticHost && row?.phase === 'host-recovering'
  if (pendingResume) pendingResume.automaticHost = false
  const hostRoot = hostThread(thread, recovering)
  const target = user && hostRoot ? executionTarget(user) : undefined
  const scope = JSON.stringify([
    canvasId,
    store.getCanvas(canvasId)?.workspaceId,
    user,
    thread.agent,
    thread.provider,
    task.target.userId,
    task.target.label,
    task.target.endpointId,
    task.target.vision !== false,
    root?.stage,
    root?.id,
    item?.id,
    item?.taskId,
    target === 'host' ? resolve(env.TONDO_ORBIT_HOST_DIR) : (target ?? null),
  ])
  const saved = row?.raw ? restoreCheckpoint(row.raw, scope, state, row.phase) : undefined
  // Yielded cells can span several samples before a safe checkpoint.
  type Operation = { name: string; id: string; outcome?: 'returned' | 'error' }
  const uncheckpointed = new Map<string, Operation>()
  function persistOperations() {
    const pending = [...uncheckpointed.values()]
    return write({
      ...(!pending.every((call) => restartableRead(call.name)) && { orbitPhase: 'executing' }),
      orbitCheckpoint: JSON.stringify({ ...current, pending }),
    })
  }
  let current: ReturnType<typeof checkpoint>
  let consumed = saved?.consumed ?? 0
  let interrupt = new AbortController()
  let pending = Promise.resolve()
  const attempt = randomUUID()
  const publish = () => broadcast(canvasId, item ? { type: 'feedback', feedback: item } : { type: 'task', task: root! })
  const activity = trackActivity(task.actor, work, publish)
  const seal = () => {
    activity.close()
    active.delete(attempt)
    if (work.orbitAttempt === attempt) {
      delete work.orbitAttempt
      publish()
    }
  }
  function enqueue(input: Guidance) {
    if (task.canceled() || task.abort.signal.aborted) return Promise.resolve(false)
    const known = work.guidance?.find((g) => g.id === input.id)
    if (known) return Promise.resolve(known.text === input.text)
    interrupt.abort()
    const result = pending.then(async () => {
      if (task.canceled() || task.abort.signal.aborted || !(await task.allowed())) return false
      const previous = work.guidance ?? []
      const same = previous.find((g) => g.id === input.id)
      if (same) return same.text === input.text
      if (previous.length >= 32 || previous.reduce((n, g) => n + g.text.length, 0) + input.text.length > 32000)
        return false
      const guidance = [...previous, input]
      await write({ guidance })
      state.trace?.record('steered')
      work.guidance = guidance
      activity.archive()
      narrateAgent(canvasId, task.actor, 'Adjusting to your message…')
      publish()
      return true
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
  if (work.guidance?.length && work.guidance.length > consumed) interrupt.abort()
  work.orbitAttempt = attempt
  active.set(attempt, { canvasId, user, add: enqueue })
  publish()
  return {
    saved,
    hostRoot,
    activity,
    steering: {
      get signal() {
        return interrupt.signal
      },
      async drain() {
        const batch = pending
        await batch
        if (batch !== pending) return []
        interrupt = new AbortController()
        const messages = work.guidance?.slice(consumed) ?? []
        consumed += messages.length
        if (messages.length && state.noChange?.answer) state.noChange = {}
        return messages.map((g) => g.text)
      },
      seal,
    },
    async beforeModel(history: Transcript, turns: number, workspace?: WorkspaceTools) {
      const started = Date.now()
      const running = !!history.cells?.length
      // An active cell can still change its workspace. Keep the prior archive
      // and the operation inventory until its last result is collected.
      if (!running) await workspace?.checkpoint()
      if (!db) return
      await Promise.all(
        [...state.mutatedFrames].map(async (id) => {
          const f = store.getFrame(id)
          if (f && persist.frameWritePending(id)) await persist.saveFrameNow(f)
        }),
      )
      await Promise.all([pendingRowWrites(canvasId), persist.pendingComponentWrites(canvasId)])
      current = checkpoint(
        scope,
        history,
        state,
        consumed,
        (saved?.turns ?? 0) + turns,
        !!(saved?.workspaceUsed || workspace?.active),
      )
      await write({
        orbitActivity: work.orbitActivity,
        orbitCheckpoint: JSON.stringify(running ? { ...current, pending: [...uncheckpointed.values()] } : current),
        orbitPhase: running
          ? 'executing'
          : workspace?.pendingProcesses
            ? 'process'
            : saved
              ? 'recovering'
              : hostRoot
                ? target === 'host'
                  ? 'host'
                  : 'managed'
                : 'ready',
      })
      if (!running) uncheckpointed.clear()
      state.trace?.record('checkpoint', { durationMs: Date.now() - started })
      pendingRecovery.delete(work)
    },
    // A model interruption or lost workspace requires an explicit retry. Keep the last durable
    // exchange for an explicit retry, without granting automatic host access.
    preserveForRetry() {
      if (
        !db ||
        !current ||
        task.canceled() ||
        (task.abort.signal.aborted && !(task.abort.signal.reason instanceof WorkspaceLost))
      )
        return false
      pendingRecovery.set(work, { automaticHost: false })
      return true
    },
    // Keep an inventory of uncertain operations. Their arguments may include
    // raw credentials, HTML or scripts, so only store their names and IDs.
    executing: (calls: { name: string; id: string }[]) => {
      if (!db) return
      for (const { name, id } of calls) uncheckpointed.set(id, { name, id })
      return persistOperations()
    },
    // The top-level exec ID alone cannot distinguish a completed nested
    // write from the next operation interrupted during execution.
    async nested({ name, id }: Operation) {
      if (!db || restartableRead(name)) return
      const operation: Operation = { name, id }
      uncheckpointed.set(id, operation)
      await persistOperations()
      return async (error: boolean) => {
        operation.outcome = error ? 'error' : 'returned'
        await persistOperations()
      }
    },
    async close() {
      seal()
      await pending
    },
  }
}
