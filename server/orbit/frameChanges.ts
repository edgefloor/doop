import { nanoid } from 'nanoid'
import type { Actor, AgentTask, Frame, OrbitFrameChange, OrbitReview, TaskFeedback } from '../../shared/types.ts'
import { afterCommit } from '../journal.ts'

// Only the actor object registered for this attempt can add to its review.
// Never infer ownership from a role name, an operation title or a read target.
const attempts = new WeakMap<Actor, { review: OrbitReview; publish(review: OrbitReview): void }>()
const MAX_FRAMES = 32

export function trackFrameChanges(actor: Actor, publish: (review: OrbitReview) => void) {
  const attempt = { review: { id: nanoid(), at: Date.now(), frames: [] }, publish }
  attempts.set(actor, attempt)
  return () => {
    if (attempts.get(actor) === attempt) attempts.delete(actor)
  }
}

/** Even two consecutive attempts by the same role need independent starting versions. */
export function needsStartingVersion(actor: Actor, frameId: string) {
  const review = attempts.get(actor)?.review
  if (!review) return false
  const prior = review.frames.find((f) => f.frameId === frameId)
  return prior ? prior.kind !== 'created' && prior.beforeId === undefined : review.frames.length < MAX_FRAMES
}

export function recordFrameChange(
  actor: Actor,
  { id: frameId, updatedAt }: Frame,
  prior?: { updatedAt: number; beforeId?: string | null; unchanged?: boolean },
) {
  const attempt = attempts.get(actor)
  if (!attempt) return
  // Capture stamps synchronously. The live frame can belong to a newer
  // writer by commit time, or the whole operation can still roll back.
  afterCommit(() => {
    if (attempts.get(actor) !== attempt) return
    const { review } = attempt
    const previous = review.frames.find((f) => f.frameId === frameId)
    if (!previous && prior?.unchanged) return
    if (!previous && review.frames.length >= MAX_FRAMES) {
      if (review.truncated) return
      attempt.review = { ...review, truncated: true }
    } else {
      const kind = previous?.kind ?? (prior ? 'changed' : 'created')
      const beforeId = previous?.beforeId === undefined ? prior?.beforeId : previous.beforeId
      const interrupted = previous && (previous.interrupted || previous.updatedAt !== prior?.updatedAt)
      const change: OrbitFrameChange = {
        frameId,
        kind,
        updatedAt,
        ...(kind === 'changed' && beforeId !== undefined && { beforeId }),
        ...(interrupted && { interrupted: true }),
      }
      const frames = previous ? review.frames.map((f) => (f === previous ? change : f)) : [...review.frames, change]
      attempt.review = { ...review, frames }
    }
    attempt.publish(attempt.review)
  })
}

// A review restore must match a server-recorded pair, even if a stale
// client resubmits the request with the latest revision from the room.
export function reviewAllowsRestore(work: AgentTask | TaskFeedback, reviewId: string, frame: Frame, versionId: string) {
  if (work.orbitAttempt || !(work.failedAt || ('taskId' in work ? work.completedAt : work.endedAt))) return false
  const review = work.orbitActivity?.find((event) => event.review?.id === reviewId)?.review
  const change = review?.frames.find((entry) => entry.frameId === frame.id)
  return (
    change?.kind === 'changed' &&
    !change.interrupted &&
    change.beforeId === versionId &&
    change.updatedAt === frame.updatedAt &&
    !frame.locked
  )
}
