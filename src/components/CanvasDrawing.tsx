import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { Frame } from '../../shared/types'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { editorSession } from '../lib/editorSession'
import type { Direction } from '../lib/history/entries'
import { historyChanged } from '../lib/history/push'
import { useCamera } from '../lib/camera'
import { currentPageCanvas } from '../lib/pages'
import { commentsVerdict, htmlVerdict, shapesInside } from '../lib/canvasGroups'
import { isDrawingTool, resolvePointerAction, type DrawingTool } from '../lib/tools'
import { gesture } from '../lib/gesture'
import { endOpenTextEdit, textEditUnder } from '../lib/textToolTarget'
import { visibleGuides } from '../lib/guides'
import { printSnapGuides } from '../lib/printGuides'
import { snapPointToGuides } from '../lib/snap'
import { constrainedVector } from '../lib/pathControls'
import { matchesChord } from '../lib/actions/chords'
import { isHandledKey, isMenuTarget, isModalTarget, isPointDelete, isTypingTarget } from '../lib/keys'
import { useT } from '../lib/i18n'
import { usePaper } from '../lib/paper'
import { Textarea } from './ui/textarea'
import {
  defaultDrawing,
  drawingBounds,
  drawingTarget,
  nearestPathAnchor,
  pathData,
  pathDrawing,
  saveDrawing,
  DRAWING_FILL,
  drawingInk,
  type Drawing,
  type DrawingTarget,
  type PathPoint,
  type Point,
} from '../lib/drawing'

interface Draft {
  drawing: Drawing
  target: DrawingTarget
  typing?: boolean
  redo?: PathPoint[]
  /* a frame dragged out takes in the shapes it encloses; a click-placed one does not */
  wrap?: boolean
  /* the shape checks a frame drag asks on every move, cached by frame html
     for the gesture so a move only redoes the cheap geometry */
  verdicts?: Map<string, { html: string; verdict: ReturnType<typeof htmlVerdict> }>
}

type PenHover = Point & Pick<PointerEvent, 'altKey' | 'shiftKey'>

function drawingPrintGuides(target: DrawingTarget) {
  if (!target.frameId) return []
  return printSnapGuides(useStore.getState().canvas?.frames.find((frame) => frame.id === target.frameId))
}

/* Hit-test the actual pointer first so Shift can still close the path or
   revisit an anchor. Alt bypasses both kinds of snap but keeps Shift. */
function penPlacement(points: PathPoint[], at: PenHover, target: DrawingTarget, zoom: number) {
  const snapped = at.altKey ? null : nearestPathAnchor(points, at, zoom)
  const last = points.at(-1)
  let placed: Point
  if (snapped !== null) {
    const { x, y } = points[snapped]!
    placed = { x, y }
  } else if (at.shiftKey && last) {
    const delta = constrainedVector(at.x - last.x, at.y - last.y)
    placed = { x: last.x + delta.x, y: last.y + delta.y }
  } else if (at.altKey) {
    placed = { x: at.x, y: at.y }
  } else {
    placed = snapPointToGuides(at, [...visibleGuides(), ...drawingPrintGuides(target)], zoom)
  }
  const closing = points.length >= 2 && snapped === 0
  const repeated = last && Math.hypot(placed.x - last.x, placed.y - last.y) * zoom <= 2
  return { placed, snapped, closing, repeated }
}

/** Stage owns the pointer capture, including presses over a frame's shield.
 *  The preview lives in world space, so pan/zoom use the same transform as frames. */
export function useCanvasDrawing(stage: RefObject<HTMLDivElement | null>) {
  const [draft, renderDraft] = useState<Draft | null>(null)
  const draftRef = useRef<Draft | null>(null)
  const cleanup = useRef<(() => void) | null>(null)
  const lastPathPress = useRef<(Point & { time: number }) | null>(null)
  /* the press a Text tool click's question to its frame belongs to */
  const textPress = useRef(0)
  const [hover, setHover] = useState<PenHover | null>(null)
  const setDraft = useCallback((value: Draft | null) => {
    draftRef.current = value
    renderDraft(value)
  }, [])
  const cancel = useCallback(() => {
    textPress.current += 1
    cleanup.current?.()
    cleanup.current = null
    lastPathPress.current = null
    setDraft(null)
    setHover(null)
  }, [setDraft])
  const finish = useCallback(
    (closed = false) => {
      const current = draftRef.current
      if (!current) return
      let drawing = current.drawing
      if (drawing.tool === 'path') {
        if (cleanup.current || !drawing.points || drawing.points.length < 2) return
        drawing = pathDrawing(drawing.points, closed)
      }
      cancel()
      useStore.getState().setTool('select')
      if (drawing.tool === 'text' && !drawing.text?.trim()) return
      void saveDrawing(drawing, current.target, { wrap: current.wrap })
    },
    [cancel],
  )

  const stepDraft = useCallback(
    (direction: Direction) => {
      const current = draftRef.current
      if (current?.drawing.tool !== 'path' || cleanup.current) return
      const redo = direction === 'redo'
      const points = current.drawing.points ?? []
      const undone = current.redo ?? []
      const point = (redo ? undone : points).at(-1)
      if (!point) return
      lastPathPress.current = null
      setHover(null)
      setDraft({
        target: current.target,
        drawing: pathDrawing(redo ? [...points, point] : points.slice(0, -1)),
        redo: redo ? undone.slice(0, -1) : [...undone, point],
      })
    },
    [setDraft],
  )

  // Menus, the palette and touch controls share the keyboard's point history.
  // Publish only availability changes, never pointer movement.
  const pathActive = draft?.drawing.tool === 'path'
  const canUndo = !!draft?.drawing.points?.length
  const canRedo = !!draft?.redo?.length
  useLayoutEffect(() => {
    if (!pathActive) return
    const { history } = editorSession()
    const owner = { undo: canUndo, redo: canRedo, step: stepDraft }
    history.draft = owner
    historyChanged()
    return () => {
      if (history.draft === owner) {
        history.draft = null
        historyChanged()
      }
    }
  }, [pathActive, canUndo, canRedo, stepDraft])

  useEffect(() => {
    const unsub = useStore.subscribe((s, prev) => {
      if (
        s.activePageId !== prev.activePageId ||
        s.canvas?.id !== prev.canvas?.id ||
        (canEditOpenCanvas(prev) && !canEditOpenCanvas(s))
      )
        return cancel()
      if (s.tool === prev.tool) return
      // Holding Z borrows the tool until keyup, without ending a pen draft.
      if (draftRef.current?.drawing.tool === 'path' && (s.tool === 'zoom' || s.tool === 'path')) {
        lastPathPress.current = null
        setHover(null)
        return
      }
      cancel()
    })
    function updateModifiers(e: KeyboardEvent) {
      if (e.key === 'Alt' || e.key === 'Shift')
        setHover((at) => (at ? { ...at, altKey: e.altKey, shiftKey: e.shiftKey } : null))
    }
    function onKey(e: KeyboardEvent) {
      const current = draftRef.current
      if (!current) return
      if (
        isHandledKey(e) ||
        isMenuTarget(e.target) ||
        isModalTarget(e.target) ||
        (isTypingTarget(e.target) && !(current.typing && e.target.matches('textarea[data-drawing-input]')))
      )
        return
      if (current.drawing.tool === 'path') {
        updateModifiers(e)
        const undo = matchesChord(e, { mod: true, key: 'z' })
        const redo =
          matchesChord(e, { mod: true, key: 'z', shift: true }) ||
          matchesChord(e, { mod: true, key: 'y', notMac: true })
        const remove = isPointDelete(e)
        if (undo || redo || remove) {
          // The draft owns these keys even at either end of its history.
          // A live drag still has its own copy of the points until release.
          e.preventDefault()
          e.stopImmediatePropagation()
          if (!e.repeat) stepDraft(redo ? 'redo' : 'undo')
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        // Esc leaves text editing the way a blur does: what was typed stays
        // (an empty draft still vanishes); a shape or path mid-gesture is dropped.
        if (current.typing) finish()
        else {
          cancel()
          useStore.getState().setTool('select')
        }
      } else if (
        (current.drawing.tool === 'path' && matchesChord(e, { key: 'Enter' })) ||
        (current.typing && e.key === 'Enter' && (e.metaKey || e.ctrlKey))
      ) {
        e.preventDefault()
        e.stopImmediatePropagation()
        // Enter may still be held after choosing a palette command.
        if (!e.repeat) finish()
      } else if (current.drawing.tool !== 'path' && !current.typing && (e.key === 'Backspace' || e.key === 'Delete')) {
        e.preventDefault()
        e.stopImmediatePropagation()
        cancel()
      }
    }
    function onBlur() {
      // Leaving the window stops a live gesture. Settled points, like typed
      // text, stay available when focus returns.
      const current = draftRef.current
      if (current?.drawing.tool === 'path' && !cleanup.current) {
        setHover(null)
        lastPathPress.current = null
      } else if (!current?.typing) cancel()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', updateModifiers, true)
    window.addEventListener('blur', onBlur)
    return () => {
      unsub()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', updateModifiers, true)
      window.removeEventListener('blur', onBlur)
      cleanup.current?.()
    }
  }, [cancel, finish, stepDraft])

  function toWorld(clientX: number, clientY: number): Point {
    const rect = stage.current!.getBoundingClientRect()
    const vp = useCamera.getState().viewport
    return { x: (clientX - rect.left - vp.x) / vp.zoom, y: (clientY - rect.top - vp.y) / vp.zoom }
  }
  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('[data-comment-ui]')) {
      cancel()
      return
    }
    /* a failed frame's Retry card (FrameFailed) is a button, not the board */
    if ((e.target as Element).closest('[data-drawing-input], [data-ruler], [data-slot="error-fallback"]')) return
    if (!e.isPrimary || gesture.pinching) {
      if (!draftRef.current?.typing) cancel()
      return
    }
    const s = useStore.getState()
    const tool = s.tool
    if (
      !isDrawingTool(tool) ||
      resolvePointerAction({
        tool,
        target: 'background',
        button: e.button,
        pointerType: e.pointerType,
        spaceHeld: s.panMode,
      }) !== 'draw'
    )
      return
    e.preventDefault()
    e.stopPropagation()
    if (draftRef.current?.typing) {
      finish()
      return
    }
    /* a press outside the text being edited ends the edit, and nothing more */
    if (tool === 'text' && endOpenTextEdit()) return
    if (tool === 'path' && cleanup.current) return
    const origin = toWorld(e.clientX, e.clientY)
    const current = draftRef.current
    // Starting over after undoing the first anchor can change the destination frame.
    const target = current?.drawing.points?.length ? current.target : drawingTarget(origin, tool)
    if (!target) return
    s.setFollowing(null)
    if (tool === 'path') {
      const points = current?.drawing.points ?? []
      const at = { ...origin, altKey: e.altKey, shiftKey: e.shiftKey }
      const zoom = useCamera.getState().viewport.zoom
      const { placed, closing, repeated } = penPlacement(points, at, target, zoom)
      // Some browsers suppress dblclick after preventDefault. A second tap
      // can be at the press itself, far from the point Shift placed.
      const prev = lastPathPress.current
      if (
        !closing &&
        points.length >= 2 &&
        prev &&
        e.timeStamp - prev.time < 400 &&
        (repeated || Math.hypot(origin.x - prev.x, origin.y - prev.y) * zoom <= 2)
      ) {
        finish()
        return
      }
      lastPathPress.current = { ...origin, time: e.timeStamp }
      if (repeated && !closing) return
      const anchors = closing ? points : [...points, placed]
      const index = closing ? 0 : anchors.length - 1
      const anchor = anchors[index]!
      setDraft({ target, drawing: pathDrawing(anchors, closing) })
      setHover(null)
      const el = e.currentTarget
      const pointerId = e.pointerId
      el.setPointerCapture(pointerId)
      function moveHandle(ev: PointerEvent) {
        if (ev.pointerId !== pointerId) return
        if (gesture.pinching) return cancel()
        const at = toWorld(ev.clientX, ev.clientY)
        const dx = at.x - origin.x
        const dy = at.y - origin.y
        if (Math.hypot(dx, dy) * useCamera.getState().viewport.zoom < 3) return
        const handle = ev.shiftKey ? constrainedVector(dx, dy) : { x: dx, y: dy }
        lastPathPress.current = null
        const next = anchors.map((p, i) => (i === index ? { ...anchor, handle } : p))
        setDraft({ target: target!, drawing: pathDrawing(next, closing) })
      }
      function upHandle(ev: PointerEvent) {
        if (ev.pointerId !== pointerId) return
        cleanup.current?.()
        cleanup.current = null
        if (gesture.pinching) return cancel()
        if (closing) finish(true)
      }
      function cancelHandle(ev: PointerEvent) {
        if (ev.pointerId === pointerId) cancel()
      }
      cleanup.current = () => {
        window.removeEventListener('pointermove', moveHandle)
        window.removeEventListener('pointerup', upHandle)
        window.removeEventListener('pointercancel', cancelHandle)
        el.removeEventListener('lostpointercapture', cancelHandle)
        if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
      }
      window.addEventListener('pointermove', moveHandle)
      window.addEventListener('pointerup', upHandle)
      window.addEventListener('pointercancel', cancelHandle)
      el.addEventListener('lostpointercapture', cancelHandle)
      return
    }
    cancel()
    const printGuides = drawingPrintGuides(target)
    function snappedWorld(ev: { clientX: number; clientY: number; altKey: boolean }): Point {
      const at = toWorld(ev.clientX, ev.clientY)
      return ev.altKey
        ? at
        : snapPointToGuides(at, [...visibleGuides(), ...printGuides], useCamera.getState().viewport.zoom)
    }
    const start = snappedWorld(e)
    const drawTool: DrawingTool = tool
    /* the Text tool on a text layer edits it rather than drawing a new text
       over it: the frame under the press is asked what is there now (the
       hover's outline may be from another spot, or there may be none yet, as
       on a first tap), and a click waits on its answer before drawing */
    const press = textPress.current
    const textUnder = tool === 'text' ? textEditUnder(e.clientX, e.clientY).catch(() => null) : Promise.resolve(null)
    setDraft({
      target,
      drawing: drawingBounds(tool, start, start),
      verdicts: tool === 'frame' ? new Map() : undefined,
    })
    const el = e.currentTarget
    const pointerId = e.pointerId
    el.setPointerCapture(pointerId)
    function move(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return cancel()
      setDraft({
        target: target!,
        drawing: drawingBounds(drawTool, start, snappedWorld(ev), ev.shiftKey),
        verdicts: draftRef.current?.verdicts,
      })
    }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return cancel()
      const end = snappedWorld(ev)
      const clicked = Math.hypot(end.x - start.x, end.y - start.y) * useCamera.getState().viewport.zoom < 3
      const drawing = clicked ? defaultDrawing(drawTool, start) : drawingBounds(drawTool, start, end, ev.shiftKey)
      cleanup.current?.()
      cleanup.current = null
      if (drawing.width < 1 || drawing.height < 1) return cancel()
      if (drawTool === 'text' && clicked) {
        void textUnder.then((editText) => {
          if (textPress.current !== press) return
          if (!editText) return setDraft({ target: target!, drawing, typing: true, wrap: false })
          cancel()
          editText()
        })
        return
      }
      setDraft({ target: target!, drawing, typing: tool === 'text', wrap: !clicked })
      if (tool !== 'text') finish()
    }
    function cancelled(ev: PointerEvent) {
      if (ev.pointerId === pointerId) cancel()
    }
    cleanup.current = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancelled)
      el.removeEventListener('lostpointercapture', cancelled)
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancelled)
    el.addEventListener('lostpointercapture', cancelled)
  }

  /* while a frame is being dragged out, each shape it would take in gets a
     brand outline so the user sees what goes inside */
  const cues = useMemo(() => {
    const d = draft?.drawing
    if (!draft || !d || d.tool !== 'frame' || draft.wrap !== undefined) return null
    const verdicts = draft.verdicts ?? new Map()
    const probe = (frame: Frame) => {
      /* the html reads are cached for the gesture; the comment check runs
         fresh over them — a comment left mid-drag still keeps the shape out */
      const cached = verdicts.get(frame.id)
      const verdict = cached?.html === frame.html ? cached.verdict : htmlVerdict(frame)
      if (cached?.html !== frame.html) verdicts.set(frame.id, { html: frame.html, verdict })
      return commentsVerdict(frame, verdict)
    }
    return shapesInside(currentPageCanvas()?.frames ?? [], d, draft.target.pageId, probe).shapes
  }, [draft])
  const preview = draft && (
    <>
      <DrawingPreview
        draft={draft}
        hover={hover}
        onText={(text, height) => setDraft({ ...draft, drawing: { ...draft.drawing, text, height } })}
        onFinish={() => finish()}
      />
      {cues?.map((f) => (
        <div
          key={f.id}
          data-frame-cue
          className="pointer-events-none absolute [box-shadow:0_0_0_calc(1px/var(--zoom,1))_var(--brand)]"
          style={{ left: f.x, top: f.y, width: f.width, height: f.height }}
        />
      ))}
    </>
  )
  /* what the pen's badge says a press would do: close the path, land on an
     anchor it already placed, or just add the next point. The answer depends
     on the zoom, so it is worked out inside the selector: the Stage, which
     calls this hook, renders again only when the badge changes, never on a
     zoom step alone */
  const penPoints = draft?.drawing.tool === 'path' ? (draft.drawing.points ?? []) : []
  const penCursor = useCamera((s) => {
    const snapped =
      hover && !hover.altKey && penPoints.length ? nearestPathAnchor(penPoints, hover, s.viewport.zoom) : null
    if (snapped === null) return 'pen' as const
    return snapped === 0 && penPoints.length >= 2 ? ('pen-close' as const) : ('pen-anchor' as const)
  })
  return {
    preview,
    penCursor,
    pathActive,
    canFinishPath: (draft?.drawing.points?.length ?? 0) >= 2,
    finish: () => finish(),
    cancel,
    onPointerDown,
    onPointerMove: (e: ReactPointerEvent) => {
      const { tool, panMode } = useStore.getState()
      if (draftRef.current?.drawing.points?.length && !cleanup.current && !panMode && tool === 'path')
        setHover({ ...toWorld(e.clientX, e.clientY), altKey: e.altKey, shiftKey: e.shiftKey })
    },
    onDoubleClick: (e: React.MouseEvent) => {
      const { tool, panMode } = useStore.getState()
      if (tool !== 'path' || lastPathPress.current === null || panMode) return
      e.preventDefault()
      e.stopPropagation()
      finish()
    },
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length >= 2 && !draftRef.current?.typing) cancel()
    },
  }
}

function DrawingPreview({
  draft,
  hover,
  onText,
  onFinish,
}: {
  draft: Draft
  hover: PenHover | null
  onText: (text: string, height: number) => void
  onFinish: () => void
}) {
  const d = draft.drawing
  const zoom = useCamera((s) => (hover ? s.viewport.zoom : 1))
  const t = useT()
  const paper = usePaper()
  const ink = drawingInk(draft.target, paper.tone)
  if (draft.typing)
    return (
      <Textarea
        variant="bare"
        data-drawing-input
        aria-label={t('stage.textInputLabel')}
        autoFocus
        placeholder={t('stage.textPlaceholder')}
        value={d.text ?? ''}
        onChange={(e) => onText(e.target.value, Math.max(d.height, e.target.scrollHeight))}
        onBlur={onFinish}
        /* the box is see-through, like the text it becomes: the ring and the
           placeholder are all that mark it on the canvas */
        className="absolute z-30 outline-solid outline-2 outline-brand"
        style={{
          color: ink,
          left: d.x,
          top: d.y,
          width: d.width,
          height: Math.max(34, d.height),
          font: '24px/1.4 Arial,sans-serif',
          overflowWrap: 'anywhere',
        }}
      />
    )
  if (d.tool === 'path') {
    const points = d.points ?? []
    if (!points.length) return null
    const placement = hover && !d.closed ? penPlacement(points, hover, draft.target, zoom) : null
    const snapped = placement?.snapped ?? null
    const closing = placement?.closing
    const preview =
      placement && !closing && !placement.repeated
        ? pathDrawing([...points, placement.placed])
        : closing
          ? pathDrawing(points, true)
          : d
    return (
      <svg
        data-path-preview
        className="pointer-events-none absolute z-20 overflow-visible"
        style={{ left: preview.x, top: preview.y }}
        width={preview.width}
        height={preview.height}
      >
        <path d={pathData(preview)} fill="none" stroke={ink} strokeWidth={2} strokeLinejoin="round" />
        {placement && snapped === null && !placement.repeated && (
          <circle
            data-path-placement=""
            cx={placement.placed.x - preview.x}
            cy={placement.placed.y - preview.y}
            r="calc(3px / var(--zoom, 1))"
            fill="white"
            stroke="var(--brand)"
            strokeWidth="calc(1.25px / var(--zoom, 1))"
          />
        )}
        {points
          .filter((p) => p.handle)
          .map((p, i) => (
            <g key={`handle-${i}`} stroke="var(--brand)" strokeWidth="calc(0.75px / var(--zoom, 1))">
              <line
                x1={p.x - p.handle!.x - preview.x}
                y1={p.y - p.handle!.y - preview.y}
                x2={p.x + p.handle!.x - preview.x}
                y2={p.y + p.handle!.y - preview.y}
              />
              {[-1, 1].map((side) => (
                <circle
                  key={side}
                  cx={p.x + side * p.handle!.x - preview.x}
                  cy={p.y + side * p.handle!.y - preview.y}
                  r="calc(2px / var(--zoom, 1))"
                  fill="var(--brand)"
                />
              ))}
            </g>
          ))}
        {points.map((p, i) => (
          <circle
            key={i}
            data-path-anchor={i}
            data-snapped={snapped === i ? 'true' : undefined}
            cx={p.x - preview.x}
            cy={p.y - preview.y}
            r="calc(2.5px / var(--zoom, 1))"
            fill={snapped === i ? 'var(--brand)' : 'white'}
            stroke="var(--brand)"
            strokeWidth="calc(0.75px / var(--zoom, 1))"
          />
        ))}
        {snapped !== null && (
          <circle
            data-path-snap={closing ? 'close' : 'anchor'}
            cx={points[snapped]!.x - preview.x}
            cy={points[snapped]!.y - preview.y}
            r="calc(7px / var(--zoom, 1))"
            fill="none"
            stroke="var(--brand)"
            strokeWidth="calc(0.75px / var(--zoom, 1))"
          />
        )}
      </svg>
    )
  }
  return <DraftBox d={d} />
}

/* the draft's outline box: the ring and fill each tool previews with */
function DraftBox({ d }: { d: Drawing }) {
  return (
    <div
      className="pointer-events-none absolute z-20 [box-shadow:0_0_0_calc(1px/var(--zoom,1))_var(--brand)]"
      style={{
        left: d.x,
        top: d.y,
        width: d.width,
        height: d.height,
        /* a frame being drawn is only its outline, as in Figma: its white
           lands with the frame on release, never covering what is behind */
        background: d.tool === 'frame' || d.tool === 'text' ? 'transparent' : DRAWING_FILL,
        borderRadius: d.tool === 'circle' ? '50%' : 0,
      }}
    />
  )
}
