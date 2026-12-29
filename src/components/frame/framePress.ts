import type { Frame } from '../../../shared/types'
import { readCanvasLayout } from '../../hooks/use-mobile'
import { frameTaps } from '../../lib/gesture'
import { canEditOpenCanvas, useStore } from '../../lib/store'
import { resolvePointerAction } from '../../lib/tools'
import type { useElementMove } from '../ElementMove'
import { designOffset } from './coordinates'
import type { DragTarget, useFrameDrag } from './useFrameDrag'
import type { useFrameEditing } from './useFrameEditing'
import type { useFrameSelection } from './useFrameSelection'

/** Match the stage's tap radius in screen pixels, even on an already selected layer. */
export const TOUCH_DRAG_DISTANCE = 6

interface PressOptions {
  frame: Frame
  selection: ReturnType<typeof useFrameSelection>
  edit: ReturnType<typeof useFrameEditing>
  elementMove: Pick<ReturnType<typeof useElementMove>, 'start'>
  commentOnFrame: () => void
  clearHover: () => void
  beginDrag: ReturnType<typeof useFrameDrag>['beginDrag']
}

/** Titles, the surface and resize handles share the same press routing. An element
 * move can hand back a press after its hit test, even after the pointer was released. */
export function framePress({
  frame,
  selection,
  edit,
  elementMove,
  commentOnFrame,
  clearHover,
  beginDrag,
}: PressOptions) {
  const { probeAt, cancelProbe, setProbe } = selection
  const { pathEdit, cropEdit, enterGroup, enterElementEdit } = edit
  return function startDrag(e: React.PointerEvent<HTMLDivElement>, target: DragTarget, skipElement = false) {
    const probeOnClick = target === 'surface'
    if ((pathEdit || cropEdit) && probeOnClick) return
    if (probeOnClick && !skipElement)
      edit.phoneTouch.current = e.pointerType === 'touch' && readCanvasLayout() === 'phone'
    const s = useStore.getState()
    const action = resolvePointerAction({
      tool: s.tool,
      target: 'frame',
      button: e.button,
      pointerType: e.pointerType,
      spaceHeld: s.panMode,
    })
    /* a pan (Hand, space held, middle button): let the event reach the
       Stage, which pans */
    if (action === 'pan') return
    if (action === 'inspect') {
      // Let the stage distinguish a tap from a pan or pinch. Even a locked
      // frame can be read, and no press here can reach the drag handlers.
      const at = designOffset(e, frame.rotation)
      frameTaps.set(e.nativeEvent, () => {
        const live = useStore.getState()
        if (live.tool !== 'inspect' || live.activePageId !== s.activePageId || !live.canvas?.frames.includes(frame))
          return
        if (!probeOnClick || live.selectedId !== frame.id || live.selectedIds.length !== 1) live.select(frame.id)
        if (!probeOnClick) live.pickElement(null)
        else if (!live.pendingFrames[frame.id]) probeAt(at.x, at.y, 'inspect')
      })
      return
    }
    if (action === 'comment') {
      /* the Comment tool: no drag — the frame is selected and a click on its
         surface opens the composer on the element under the pointer */
      e.stopPropagation()
      e.preventDefault()
      if (!s.selectedIds.includes(frame.id)) s.select(frame.id)
      if (probeOnClick) {
        const at = designOffset(e, frame.rotation)
        probeAt(at.x, at.y, 'comment')
      } else if (target === 'title') {
        /* the frame's name: a comment on the frame as a whole, the one a
           frame filled edge to edge by its layers leaves no background for */
        commentOnFrame()
      }
      return
    }
    /* a locked frame is not the stage's to select, move or resize: the press
       falls through to the Stage, which treats it as empty canvas */
    if (action !== 'frame-drag' || frame.locked || selection.shellLocked) return
    /* On touch, drag a selection deliberately. Over the rest of the board
       let the stage pan, picking under the finger only if it was a tap. */
    if (e.pointerType === 'touch' && !skipElement && (probeOnClick || target === 'title')) {
      const at = designOffset(e, frame.rotation)
      const onSelection =
        s.selectedIds.includes(frame.id) &&
        (!probeOnClick ||
          !selection.wantedSel ||
          selection.shellPicked ||
          selection.picked.some((selector) => {
            const box = selector === selection.probe?.selector ? selection.probe.rect : selection.pickRects[selector]
            return box && at.x >= box.x && at.y >= box.y && at.x <= box.x + box.width && at.y <= box.y + box.height
          }))
      if (!onSelection || !canEditOpenCanvas(s) || s.pendingFrames[frame.id]) {
        frameTaps.set(e.nativeEvent, () => {
          const live = useStore.getState()
          if (live.tool !== 'select' || live.activePageId !== s.activePageId || !live.canvas?.frames.includes(frame))
            return
          live.select(frame.id, { keepInspector: !probeOnClick })
          if (!canEditOpenCanvas(live) || live.pendingFrames[frame.id]) return
          if (probeOnClick) probeAt(at.x, at.y, 'tap')
          else if (readCanvasLayout() === 'phone') live.openInspector()
          else live.showInspector()
        })
        return
      }
    }
    if (!canEditOpenCanvas(s)) {
      e.stopPropagation()
      if (!s.selectedIds.includes(frame.id)) s.select(frame.id)
      return
    }
    // A new surface press supersedes the previous click, including an iframe
    // reply that is already in flight when the next layer starts moving.
    if (probeOnClick && !skipElement) cancelProbe()
    if (
      probeOnClick &&
      !skipElement &&
      elementMove.start(
        e,
        (press, move, released) => {
          const drag = startDrag(press, target, true)
          if (move) drag?.move(move)
          if (released) drag?.up()
        },
        (selector, picked) => {
          /* a double-click on a picked group goes into it, else edits. The
             browser's own dblclick may have gone in already: from the pick
             the press saw, both go to the same layer */
          const at = designOffset(e, frame.rotation)
          void enterGroup(at, picked).then((entered) => {
            if (!entered) void enterElementEdit({ selector })
          })
        },
        (hit) => {
          clearHover()
          setProbe(hit)
        },
      )
    )
      return
    return beginDrag(e, target)
  }
}
