import { afterCommit, atomic } from '../journal.ts'
import { store } from '../store.ts'
import { notifyUsers } from '../userEvents.ts'
import { workspaceMemberIds } from '../workspaces.ts'
import * as persist from '../db/persist.ts'
import { accessWrite } from '../accessReads.ts'
import * as thumbs from '../thumbs.ts'
import { forgetLibrary } from '../componentLibrary.ts'
import type { Actor } from '../../shared/types.ts'
import { broadcast, logActivity } from './effects.ts'
import { forgetFrameHistory } from './versions.ts'
import { dropMemoryLogs } from './memory.ts'
import { dropTaskLogs } from './taskLog.ts'
import { dropComments } from './commentLog.ts'

/** Remove a canvas with everything attached to it; viewers are told to leave. Its row and invites
 *  go first, awaited (`persist.deleteCanvasRow`), so nobody keeps access to it; when Postgres does
 *  not take that, nothing changes and the error goes to the caller (AccessNotSaved). */
export async function deleteCanvas(canvasId: string, expectedUpdatedAt?: number): Promise<boolean> {
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return false
  if (expectedUpdatedAt !== undefined && canvas.updatedAt !== expectedUpdatedAt) return false
  const reviewed =
    expectedUpdatedAt === undefined
      ? undefined
      : (storedUpdatedAt: number) =>
          storedUpdatedAt === expectedUpdatedAt && store.canvasIfLoaded(canvasId)?.updatedAt === expectedUpdatedAt
  if (!(await accessWrite(persist.deleteCanvasRow(canvasId, reviewed)))) return false
  if (!dropCanvas(canvasId)) return false
  // Home tabs have no canvas room. Send only a refresh ping, even for restricted folders.
  afterCommit(() =>
    notifyUsers(
      [
        ...(canvas.ownerId ? [canvas.ownerId] : []),
        ...(canvas.memberIds ?? []),
        ...(canvas.workspaceId ? workspaceMemberIds(canvas.workspaceId) : []),
      ],
      { type: 'canvases' },
    ),
  )
  return true
}

/** A canvas whose row is deleted already: the copy this server holds goes, and its viewers are told
 *  to leave. False when the server does not hold it. */
export const dropCanvas = atomic(function dropCanvas(canvasId: string): boolean {
  /* one not in memory (never opened since boot, or left idle) has no copy here, and is not taken in
     by an open that was reading it */
  const c = store.deleteCanvas(canvasId)
  forgetLibrary(canvasId)
  if (!c) return false
  for (const f of c.frames) {
    afterCommit(() => thumbs.purge(f.id))
    forgetFrameHistory(f.id)
  }
  broadcast(canvasId, { type: 'canvas:deleted' })
  dropTaskLogs(canvasId)
  dropComments(canvasId)
  dropMemoryLogs(canvasId)
  return true
})

/** "Set as thumbnail": the frame the canvas is previewed by on dashboards, or
 *  null to go back to the default (its first frame). Undefined when the canvas
 *  or the frame on it is gone. */
export function setCanvasThumbnail(canvasId: string, frameId: string | null, actor: Actor) {
  const canvas = store.setThumbnail(canvasId, frameId)
  if (!canvas) return undefined
  broadcast(canvasId, { type: 'canvas:thumbnail', frameId, actor })
  const frame = frameId ? store.getFrame(frameId) : undefined
  logActivity(
    canvasId,
    actor,
    frame ? `set “${frame.name}” as the canvas thumbnail` : 'reset the canvas thumbnail',
    frame?.id,
  )
  return canvas
}

export function renameCanvas(canvasId: string, name: string, actor: Actor) {
  /* the same name changes nothing, so nobody is told it did */
  const current = store.getCanvas(canvasId)
  if (current?.name === name) return current
  const canvas = store.renameCanvas(canvasId, name)
  if (!canvas) return undefined
  broadcast(canvasId, { type: 'canvas:renamed', name, actor })
  logActivity(canvasId, actor, `renamed the canvas to “${name}”`)
  return canvas
}
