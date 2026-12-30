import type { AgentTask, TaskFeedback } from '../../shared/types.ts'

// Cold reads and interrupted model turns can carry pending checkpoints. Keep this server-side,
// including when the same card is retried after a failed access check.
type Work = AgentTask | TaskFeedback
export const pendingRecovery = new WeakMap<Work, { automaticHost: boolean }>()

export function hydrated<T extends Work>(work: T, phase: string | null): T {
  if (phase) pendingRecovery.set(work, { automaticHost: phase === 'host-recovering' && !work.failedAt })
  return work
}

export class RecoveryError extends Error {
  constructor(message = 'The original Orbit connection or task changed. Restore it before retrying.') {
    super(message)
  }
}

// A lost lease aborts generation immediately, but it is not a user Stop.
// The result of any outstanding operation is unknown until reconciled.
export class WorkspaceLost extends RecoveryError {
  constructor() {
    super(
      'Orbit lost its workspace connection. Check the latest canvas edits and saved files before retrying. Unfinished commands may have taken effect.',
    )
  }
}
