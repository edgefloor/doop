import { pendingRecovery } from './recovery.ts'
import { resolveThread, type Thread } from '../resident/thread.ts'
import type { AgentTask, TaskFeedback } from '../../shared/types.ts'
import { env } from '../env.ts'

// A payer or a card's original author alone cannot authorize a shell. Only
// interactive submissions in this process carry the authenticated sender.
// A restart can also continue an already authorized private checkpoint.
// The caller must validate its exact scope before exposing any host tool.
const grants = new WeakSet<AgentTask | TaskFeedback>()

export function markInteractive(item: AgentTask | TaskFeedback, sender: string | undefined) {
  grants.delete(item)
  const pending = pendingRecovery.get(item)
  if (pending) pending.automaticHost = false
  if (sender && !env.TONDO_HOSTED && sender === env.TONDO_ORBIT_HOST_USER_ID) grants.add(item)
}

export function hostThread(thread: Thread, recovering = false) {
  if (env.TONDO_HOSTED || !thread.requesterId || env.TONDO_ORBIT_HOST_USER_ID !== thread.requesterId) return
  const resolved = resolveThread(thread)
  // Session history can resume a trimmed card. A host grant requires the original card.
  if (!resolved?.task || resolved.task.kind || (!recovering && !grants.has(resolved.item ?? resolved.task))) return
  return resolved.task.id
}

// Shutdown must wait for process groups and Chromium, even when the editor
// has disconnected and there are no HTTP requests left to drain.
const active = new Map<AbortController, Promise<unknown>>()
let stopping = false

export async function runOnHost<T>(controller: AbortController, start: () => Promise<T>) {
  if (stopping) throw new Error('Server shutting down')
  const run = start()
  active.set(controller, run)
  try {
    return await run
  } finally {
    active.delete(controller)
  }
}

export async function stopHostRuns() {
  stopping = true
  for (const controller of active.keys()) controller.abort()
  await Promise.allSettled(active.values())
}
