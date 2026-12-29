import type { Actor, Canvas } from '../shared/types.ts'
import * as actions from './actions.ts'
import { runCanvasWrite } from './canvasWrites.ts'
import {
  ComponentError,
  libraryConsumers,
  LibraryReviewChanged,
  requireCurrentReview,
  requireLibraryPlan,
  requireLibraryPublisher,
  type LibrarySkippedConsumer,
  type LibraryUpdateOptions,
  type LibraryUpdateReport,
} from './componentActions.ts'
import { isLibrary, LibraryAdoptError } from './componentLibrary.ts'
import { checkpoint } from './journal.ts'
import * as propagation from './propagation.ts'
import { store } from './store.ts'
import { WorkBudgetError } from './workBudget.ts'

/** A reviewed request can find the publication withdrawn since preview. Each
 *  selected canvas then reports a change, just as for a partial withdrawal. */
export function requireUpdateLibrary(libraryCanvasId: string, publisherId: string | undefined, reviewed = false) {
  const library = store.getCanvas(libraryCanvasId)
  if (!library) throw new ComponentError('canvas not found')
  requireLibraryPlan(library, 'Updating the canvases that use a library')
  requireLibraryPublisher(library, publisherId)
  if (!reviewed && !isLibrary(library.id))
    throw new ComponentError(
      'this canvas has not published a library, so no canvas follows it — publish_library comes first',
    )
  return library
}

class EditAccessLost extends Error {}

type Target = { canvas_id: string; revision?: string }

function identity(canvas: Canvas) {
  return { canvas_id: canvas.id, canvas_name: canvas.name }
}

function noEditAccess(canvas?: Canvas): LibrarySkippedConsumer {
  return {
    ...(canvas && identity(canvas)),
    reason: 'no_edit_access',
    message: 'this account may not edit that canvas; someone who can has to pull the update there',
  }
}

/** Bring every canvas of the workspace that uses this library up to its latest
 *  publication, in one step. Publishing never does this: it is its own act, by someone
 *  who may edit each canvas it changes, and it reports canvas by canvas what it did.
 *  Each pull is the ordinary one (pullFromLibrary): history is filed, approved frames
 *  keep their sign-off and the canvas's room is told.
 *
 *  Each canvas's pull is a write of its own through the canvas write entry (`pull-library`),
 *  committed here before the next (`checkpoint()`), so a canvas that is done stays done.
 *  When a canvas's step (its load, its pull, the wait for its frames) is refused or runs out
 *  of work budget after a pull was committed, the walk stops and the report says how far it
 *  got: that canvas as `failed`, the ones not reached that still use the library as
 *  `not_reached`. Before any pull was committed, or for anything that is not such a refusal
 *  (logged with its stack), the call fails as it always did.
 *
 *  Frame HTML is loaded per canvas (store.load), and a pull reads and rewrites the
 *  consumer's frames, so each consumer is loaded and held while it is worked on: one
 *  at a time, so a workspace of many canvases is never all in memory for this. */
export async function updateLibraryConsumers(
  libraryCanvasId: string,
  actor: Actor,
  options: LibraryUpdateOptions,
): Promise<LibraryUpdateReport> {
  const library = requireUpdateLibrary(libraryCanvasId, options.publisherId, !!options.reviewed)
  const report: LibraryUpdateReport = {
    library: identity(library),
    canvases: [],
    skipped: [],
  }
  // The submitted list is the entire scope, even when a reviewed link has since disappeared.
  const waiting: readonly Target[] =
    options.reviewed ?? (await libraryConsumers(library)).filter((consumer) => consumer.update_waiting)
  /* has any pull been committed? From then on the call no longer fails for a refusal or a
     spent budget: it reports how far it got */
  let committed = false
  for (const [index, consumer] of waiting.entries()) {
    const { canvas_id: id, revision } = consumer
    if (!(await options.canRead(id))) {
      report.skipped.push(noEditAccess())
      continue
    }
    const other = await store.open(id)
    if (!other) continue
    if (!(await options.canEdit(id))) {
      report.skipped.push(noEditAccess(other))
      continue
    }
    /* whether this canvas's own pull was committed before something failed */
    let landed = false
    try {
      // Avoid loading frames for stale selections. Both writers check again at dispatch.
      requireCurrentReview(library, other, revision)
      const canvas = await store.load(id)
      /* deleted, or moved out of the workspace, while an earlier canvas was being read */
      if (!canvas) continue
      const release = store.hold(canvas.id)
      try {
        const { update, refusal } = await runCanvasWrite(canvas.id, {
          type: 'pull-library',
          library: library.id,
          revision,
          actor,
          // Both hosts ask after the frame, revision, property commit and seed waits.
          authorize: async () => {
            if (!(await options.canEdit(id))) throw new EditAccessLost()
            requireUpdateLibrary(library.id, options.publisherId, revision !== undefined)
          },
        })
        /* a sub-commit per canvas, as this always made: the pull is sent and its frames enter
           the queue now, before the wait below (which would otherwise wait on a queue nothing
           has reached yet), and a canvas that is done stays done if a later one fails. Like
           every checkpoint it commits all the calling operation has done so far, not only the
           pull, as it did before the entry */
        checkpoint()
        committed = landed = true
        if (update) {
          /* the pull only queued its frames (all of them: the canvas is loaded): wait here,
             canvas held, for the ones it really changed. The wait blocks nothing (the queue
             works a frame per tick), and keeps the canvases this walks through in memory one
             at a time. */
          const drained = (await propagation.whenCanvasIdle(canvas.id)).propagate
          report.canvases.push({
            ...update,
            frames_changed: drained?.frames.length ?? 0,
            approvals_withdrawn: drained?.frames.filter((frame) => frame.approvalLost).length ?? 0,
          })
        }
        if (refusal) report.skipped.push({ ...identity(other), reason: 'failed', message: refusal })
      } finally {
        release()
      }
    } catch (error) {
      if (error instanceof EditAccessLost) {
        report.skipped.push(noEditAccess((await options.canRead(id)) ? other : undefined))
        continue
      }
      if (error instanceof LibraryReviewChanged) {
        report.skipped.push({
          ...identity(other),
          reason: 'changed',
          message: 'The publication or linked components changed. Review this canvas again before updating.',
        })
        continue
      }
      const said = stopMessage(error)
      /* not a refusal that can be put into words: logged, and the call fails, as it always did */
      if (said === undefined) {
        console.error(`[library] updating the canvases using ${library.id} failed`, error)
        throw error
      }
      /* nothing committed yet: the call fails whole, its operation undone, as it always did */
      if (!committed) throw error
      report.skipped.push({
        ...identity(other),
        reason: 'failed',
        message: landed
          ? `the update was applied here, but stopped before its frames were counted: ${said}`
          : `the update stopped here, and nothing was changed on this canvas: ${said}`,
      })
      await notReached(library, waiting.slice(index + 1), report, options)
      break
    }
  }
  if (report.canvases.length) {
    const count = report.canvases.length
    actions.logComponent(
      library.id,
      actor,
      `updated ${count} canvas${count === 1 ? '' : 'es'} to this library’s latest publication`,
    )
    /* the library's own panel counts who is behind: it reads again */
    actions.broadcastLibrary(library, actor)
  }
  return report
}

/** Why the walk stopped, in words fit for the person: a refusal's own message, a fixed one for
 *  a spent work budget; undefined for anything else (an internal failure, never shown). */
function stopMessage(error: unknown): string | undefined {
  if (error instanceof ComponentError || error instanceof LibraryAdoptError) return error.message
  if (error instanceof WorkBudgetError) return 'this update ran out of its work budget; run it again to continue'
  return undefined
}

/** Omit visible canvases that no longer use the library. For an unreadable id the
 *  answer must be the same whether or not the submitted id belonged to a consumer. */
async function notReached(
  library: Canvas,
  rest: readonly Target[],
  report: LibraryUpdateReport,
  options: LibraryUpdateOptions,
) {
  const using = new Set((await libraryConsumers(library)).map((consumer) => consumer.canvas_id))
  for (const { canvas_id } of rest) {
    if (!(await options.canRead(canvas_id))) {
      report.skipped.push(noEditAccess())
      continue
    }
    if (!using.has(canvas_id)) continue
    const canvas = store.canvasIfLoaded(canvas_id)
    if (!canvas) continue
    report.skipped.push(
      (await options.canEdit(canvas_id))
        ? {
            ...identity(canvas),
            reason: 'not_reached',
            message: 'not reached: the update stopped at an earlier canvas; nothing was changed here',
          }
        : noEditAccess(canvas),
    )
  }
}
