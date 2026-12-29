import { beginMutation } from './editorMutation'
import type { ClientCanvas, CanvasPageInfo, Frame } from '../../shared/types'
import { canvasPages, framePageId, samePages } from '../../shared/pages'
import { stackOf } from '../../shared/frameStack'
import { api, ApiError } from './api'
import { canEditOpenCanvas, canEditSelection, type State, useStore } from './store'
import { t } from './i18n'
import { isStackLocked } from './layerEdits'
import { movedFrameFlags } from './frameMutations'
import { upsertRoomFrame } from './ws'
import { pageBackground } from '../../shared/pageBackground'
import { guidesLeaving, recordPageBackground, recordPageCopy, recordPages, recordUpdates } from './history'

export function savePages(canvas: ClientCanvas, next: CanvasPageInfo[], selectId?: string) {
  const mutation = beginMutation(canvas.id)
  return mutation.track(savePagesAndRecord())

  async function savePagesAndRecord() {
    const expected = canvasPages(canvas)
    const activeBefore = useStore.getState().activePageId
    /* the guides a deleted page takes with it, for undo to bring back */
    const leaving = guidesLeaving(canvas, next)
    try {
      const saved = await api.setPages(canvas.id, next, expected)
      const state = useStore.getState()
      if (!mutation.current() || !state.canvas) return
      const activeAfter = selectId ?? (saved.some((p) => p.id === activeBefore) ? activeBefore : saved[0]!.id)
      recordPages(canvas.id, expected, saved, activeBefore, activeAfter, leaving)
      // A newer broadcast can arrive before this HTTP response.
      if (!samePages(canvasPages(state.canvas), expected) && !samePages(canvasPages(state.canvas), saved)) return
      state.setPages(saved, canvas.id)
      if (selectId) state.setActivePage(selectId)
    } catch (error) {
      if (!mutation.current()) return
      if (error instanceof ApiError && error.status === 409 && Array.isArray(error.body.pages)) {
        // Refresh instead of replacing a possibly newer WebSocket state with the rejected save.
        const beforeRefresh = canvasPages(useStore.getState().canvas!)
        const current = await api.getCanvas(canvas.id)
        const state = useStore.getState()
        if (mutation.current() && state.canvas && samePages(canvasPages(state.canvas), beforeRefresh)) {
          state.setPages(canvasPages(current), canvas.id)
        }
      }
      throw error
    }
  }
}

/** Copy a page and its frames in one server call, then show the copy. */
export function duplicatePage(canvas: ClientCanvas, pageId: string) {
  const mutation = beginMutation(canvas.id)
  const task = (async () => {
    const expected = canvasPages(canvas)
    const activeBefore = useStore.getState().activePageId
    const copy = await api.duplicatePage(canvas.id, pageId)
    const state = useStore.getState()
    if (!mutation.current() || !state.canvas) return
    /* history holds only this action's change (the copy after its source),
       not whatever collaborators did to the list meanwhile, so undo takes
       back the copy alone */
    const after = [...expected]
    after.splice(expected.findIndex((page) => page.id === pageId) + 1, 0, copy.page)
    recordPageCopy(canvas.id, expected, after, activeBefore, copy.page.id, copy.frames)
    /* the broadcast usually lands first; a page list or frame that already
       moved on past this response is left alone */
    if (samePages(canvasPages(state.canvas), expected)) state.setPages(copy.pages, canvas.id)
    for (const frame of copy.frames) {
      const local = state.canvas.frames.find((f) => f.id === frame.id)
      if (local && local.updatedAt >= frame.updatedAt) continue
      if (frame.html === undefined) upsertRoomFrame(frame)
      else state.upsertFrame(frame)
    }
    useStore.getState().setActivePage(copy.page.id)
  })()
  return mutation.track(task)
}

/** A reconnect may retain IDs a peer moved off-page. A standalone shape's
 * lock lives in its HTML, so a placeholder cannot establish eligibility. */
export function canMoveFromPage(
  canvas: ClientCanvas,
  frame: Frame,
  source: string | null,
  state: Pick<State, 'pendingFrames' | 'stalePages'> = useStore.getState(),
) {
  if (!source || state.stalePages[source] || state.pendingFrames[frame.id]) return false
  return framePageId(canvas, frame) === source && !isStackLocked(frame)
}

/* A previous member's save may have given a teammate time to lock, delete
   or move this one. Check again before applying the reply. */
function frameAtSource(before: Frame, source: string, destination: string) {
  const { canvas } = useStore.getState()
  if (!canvas) return null
  const pages = canvasPages(canvas)
  if (!pages.some((p) => p.id === source) || !pages.some((p) => p.id === destination)) return null
  const local = canvas.frames.find((f) => f.id === before.id)
  return local && local.updatedAt === before.updatedAt && framePageId(canvas, local) === source ? local : null
}

export function moveFramesToPage(canvas: ClientCanvas, ids: string[], pageId: string) {
  const mutation = beginMutation(canvas.id)
  const task = (async () => {
    // Check the tool once at dispatch. A move already submitted in Edit
    // keeps its undo step and finishes the batch while inspecting.
    const initial = useStore.getState()
    if (!canEditSelection(initial)) return
    const { selectedIds, activePageId: source } = initial
    if (!source || source === pageId) return
    let follow = true
    let openedThread = false
    /* Moving off the page prunes the selection in the same store update as
       the frame, often via the room before the reply. A separate pick or
       page switch takes precedence, even if it leaves an empty selection. */
    const stop = useStore.subscribe((state, prev) => {
      if (state.activePageId !== prev.activePageId) follow = false
      if (state.openCommentThreadId && state.openCommentThreadId !== prev.openCommentThreadId) openedThread = true
      if (state.canvas !== prev.canvas) return
      if (state.selectedIds !== prev.selectedIds || state.selectedElement !== prev.selectedElement) follow = false
      if (state.selectedGuideId !== prev.selectedGuideId) follow = false
    })
    let requested = 0
    const moved: Parameters<typeof recordUpdates>[0] = []
    const arrived = new Set<string>()
    let completed = 0
    try {
      for (const id of ids) {
        if (!mutation.current()) return
        const before = canvas.frames.find((f) => f.id === id)
        if (!before || !canMoveFromPage(canvas, before, source, initial)) continue
        requested++
        const current = frameAtSource(before, source, pageId)
        if (!current || !canEditOpenCanvas(useStore.getState()) || !canMoveFromPage(canvas, current, source)) continue
        const frame = await api.updateFrame(id, { pageId }, before.updatedAt)
        if (!mutation.current()) return
        const local = frameAtSource(before, source, pageId)
        // The move owns the page and stack position. Keep a lock or shape
        // edit made locally while waiting, even if its version has not advanced.
        const state = useStore.getState()
        if (local) state.upsertFrameMeta(movedFrameFlags(before, local, frame))
        else {
          const echo = state.canvas?.frames.find((f) => f.id === id)
          if (echo && echo.updatedAt === frame.updatedAt && framePageId(state.canvas!, echo) === pageId) {
            const flags = movedFrameFlags(before, echo, echo)
            if (flags.locked !== echo.locked || flags.hidden !== echo.hidden) state.upsertFrameMeta(flags)
          }
        }
        /* the server puts it in front on its new page; undo puts it back
           where it was in the old page's stack, not in front there */
        moved.push({
          frameId: id,
          before: { pageId: source, z: stackOf(before) },
          after: { pageId, z: stackOf(frame) },
        })
      }
    } finally {
      stop()
      const state = useStore.getState()
      const live = state.canvas
      if (mutation.current() && live && canvasPages(live).some((page) => page.id === pageId)) {
        const here = new Map(live.frames.filter((f) => framePageId(live, f) === pageId).map((f) => [f.id, f]))
        const successful = moved.filter(({ frameId }) => here.has(frameId))
        completed = successful.length
        // A lock acquired after arrival prevents selection, but the move still owns its undo step.
        recordUpdates(successful)
        for (const { frameId } of successful) if (!isStackLocked(here.get(frameId)!)) arrived.add(frameId)
      } else follow = false
      // The room clears the primary as each frame leaves. On partial failure
      // keep the remaining selection usable without revisiting another page.
      if (follow && !state.selectedId && state.selectedIds.length && live) {
        const remaining = new Set(live.frames.filter((f) => framePageId(live, f) === source).map((f) => f.id))
        state.selectMany(state.selectedIds.filter((id) => remaining.has(id)))
      }
    }
    if (mutation.current() && completed < requested) useStore.getState().pushNotice(t('panels.pagesMoveFailed'))
    if (!follow || openedThread || !arrived.size) return
    /* Callers send stack order. Keep the person's primary frame last. */
    const order = new Set([...selectedIds, ...ids])
    useStore.getState().selectMany([...order].filter((id) => arrived.has(id)))
  })()
  return mutation.track(task)
}

/** The color the open canvas shows for a page right now. */
function shownBackground(canvasId: string, pageId: string): string | null {
  const canvas = useStore.getState().canvas
  if (canvas?.id !== canvasId) return null
  return pageBackground(canvasPages(canvas).find((page) => page.id === pageId))
}

/* One page's color writes in flight, run one after another so they land in
   the order they were made. `saved` is what the server last accepted, which
   a failed write puts back when no newer edit of the page is queued. */
type BackgroundWrites = { tail: Promise<unknown>; latest: number; saved: string | null; shown: string | null }
/* The server must see already submitted writes in order across visits.
   Only the originating session gets the undo entry and UI updates. */
const backgroundWrites = new Map<string, BackgroundWrites>()

/** Paint a page's canvas (`#rrggbb`) or put the theme paper back (null):
 *  shown at once, saved through the API, one undo step per save that lands.
 *  A failed save puts back what the server holds, unless the page has been
 *  painted again since; a save finishing after the canvas was left (or
 *  revisited, under a fresh history) touches nothing. */
export function setPageBackground(canvas: ClientCanvas, pageId: string, color: string | null) {
  const state = useStore.getState()
  if (state.canvas?.id !== canvas.id) return Promise.resolve()
  const before = pageBackground(canvasPages(state.canvas).find((page) => page.id === pageId))
  if (before === color) return Promise.resolve()
  state.setPageBackgroundLocal(pageId, color)
  const key = `${canvas.id}:${pageId}`
  const mutation = beginMutation(canvas.id)
  const queue = backgroundWrites.get(key) ?? { tail: Promise.resolve(), latest: 0, saved: before, shown: before }
  backgroundWrites.set(key, queue)
  /* a color this queue did not paint arrived meanwhile (a teammate's): that
     is what the person saw before this edit, so it is what undo and a
     failed save go back to */
  if (before !== queue.shown) queue.saved = before
  queue.shown = color
  const seq = ++queue.latest
  /* the canvas this save was made on is still open, under the same history */
  const { current } = mutation
  const task = queue.tail
    .then(() => api.setPageBackground(canvas.id, pageId, color))
    .then(
      () => {
        const from = queue.saved
        queue.saved = color
        if (current()) recordPageBackground(canvas.id, pageId, from, color)
      },
      (error: unknown) => {
        /* put back what the server holds, unless a newer edit of this page
           is queued or the page already shows a color from elsewhere */
        if (current() && queue.latest === seq && shownBackground(canvas.id, pageId) === queue.shown) {
          useStore.getState().setPageBackgroundLocal(pageId, queue.saved)
          queue.shown = queue.saved
        }
        throw error
      },
    )
    .finally(() => {
      if (queue.latest === seq) backgroundWrites.delete(key)
    })
  void mutation.track(task)
  /* the queue carries on past a failed write; the caller still hears of it */
  queue.tail = task.catch(() => undefined)
  return task
}
