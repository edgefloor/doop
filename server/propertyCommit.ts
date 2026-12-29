/** The database holds row locks, but the legacy writer can still change
 * memory synchronously. Close that gap from the final generation check
 * through COMMIT. No lock is held while waiting for an earlier save. */
type Commit = 'property' | 'delete'
const committing = new Map<string, { kind: Commit; done: Promise<void> }>()

export function pendingPropertyCommit(canvasId: string) {
  return committing.get(canvasId)?.done
}

export class PropertyCommitPending extends Error {
  constructor(kind: Commit) {
    super(kind === 'delete' ? 'This canvas is being deleted.' : 'A component edit is being saved. Retry this change.')
  }
}

/** Commands wait at dispatch. A writer already in flight (e.g. a worker
 * result) must instead retry with a fresh view of the frame. */
export function checkPropertyCommit(canvasId: string) {
  const pending = committing.get(canvasId)
  if (pending) throw new PropertyCommitPending(pending.kind)
}

/** Changes independent of a property edit must still respect permanent deletion. */
export function checkCanvasDeletion(canvasId: string) {
  if (committing.get(canvasId)?.kind === 'delete') throw new PropertyCommitPending('delete')
}

export function holdPropertyCommit(canvasId: string, kind: Commit = 'property') {
  checkPropertyCommit(canvasId)
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  committing.set(canvasId, { kind, done: promise })
  return () => {
    committing.delete(canvasId)
    resolve()
  }
}
