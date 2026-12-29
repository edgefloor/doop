import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Frame } from '../../shared/types'
import { isCanvasElement, nearestPathAnchor, type PathPoint, type Point } from '../lib/drawing'
import { requestFrame } from '../lib/frameBridge'
import { showFrameHtml } from '../lib/frameCompose'
import { gesture } from '../lib/gesture'
import { beginMutation } from '../lib/editorMutation'
import { NUDGE_PAUSE_MS } from '../lib/nudgeTiming'
import { bendSegment, segmentTarget } from '../lib/pathBend'
import { axisLock, controlPosition, localDelta, moveControl, type Handle } from '../lib/pathControls'
import { matchesChord } from '../lib/actions/chords'
import { isControlTarget, isHandledKey, isMenuTarget, isModalTarget, isPointDelete, isTypingTarget } from '../lib/keys'
import {
  editablePathData,
  loadPathEdit,
  mapPathPoint,
  savePathEdit,
  type EditablePath,
  type PathEditSource,
  type PathMatrix,
} from '../lib/pathEditing'
import { multiply, pointOnSegment, segments, splitSegment } from '../lib/svgPath'
import { frameTurnMatrix } from '../../shared/frameRotation'
import { screenPx } from '../lib/layoutZoom'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { useT } from '../lib/i18n'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { TrashIcon, VectorIcon } from './ui/icons'

interface SegmentTarget {
  subpath: number
  index: number
  pair: [PathPoint, PathPoint]
  at: number
}

interface Selection {
  flat: number
  handle?: Handle
}

interface BendPreview {
  point: Point
  original: [PathPoint, PathPoint]
  delta: Point
}

const DIRECTIONS: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
}

/** One anchor of the path, addressed by its subpath and its place in it;
 *  `flat` numbers every anchor of the path in order, for the markup. */
interface Anchor {
  subpath: number
  index: number
  flat: number
  point: PathPoint
}

function anchorsOf(path: EditablePath): Anchor[] {
  const out: Anchor[] = []
  path.subpaths.forEach((subpath, s) =>
    subpath.points.forEach((point, i) => out.push({ subpath: s, index: i, flat: out.length, point })),
  )
  return out
}

function replacePoint(path: EditablePath, anchor: Anchor, point: PathPoint): EditablePath {
  return {
    subpaths: path.subpaths.map((subpath, s) =>
      s === anchor.subpath
        ? { ...subpath, points: subpath.points.map((p, i) => (i === anchor.index ? point : p)) }
        : subpath,
    ),
  }
}

export function PathEditor({
  frame,
  initial,
  onClose,
}: {
  frame: Frame
  initial: PathEditSource
  onClose: () => void
}) {
  const [source, setSource] = useState(initial)
  const [path, setPath] = useState<EditablePath>(initial)
  const [selected, setSelected] = useState<Selection | null>(null)
  const [bend, setBend] = useState<BendPreview | null>(null)
  const hover = useRef<SVGCircleElement>(null)
  const nudges = useRef<{ path: EditablePath; timer: number; end: (save?: boolean) => void } | null>(null)
  const [snapped, setSnapped] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const alive = useRef(true)
  const cleanup = useRef<(() => void) | null>(null)
  const revision = useRef(0)
  const t = useT()
  const stage = document.querySelector<HTMLElement>('.stage')
  const world = stage?.querySelector('.world')
  const border = isCanvasElement(frame.html) ? 0 : 1
  /* the path's place on the canvas: its own matrix, moved to the frame
     and turned with the frame about the frame's centre */
  const placed: PathMatrix = [...source.matrix]
  placed[4] += frame.x + border
  placed[5] += frame.y + border
  const matrix: PathMatrix = multiply(frameTurnMatrix(frame), placed)
  const anchors = anchorsOf(path)
  const current = selected ? anchors[selected.flat] : undefined
  const handle = selected?.handle && current?.point[selected.handle] ? selected.handle : undefined

  const refresh = useCallback(
    async (frameId: string) => {
      const current = ++revision.current
      const latestFrame = () => useStore.getState().canvas?.frames.find((f) => f.id === frameId)
      while (alive.current && current === revision.current) {
        const latest = latestFrame()
        if (!latest) return
        await showFrameHtml(latest.id, latest.html)
        const next = await loadPathEdit(latest, { selector: initial.selector })
        if (!alive.current || current !== revision.current) return
        // Undo or a room update can land during either round trip.
        if (latest !== latestFrame()) continue
        if (!next) return onClose()
        if (hover.current) hover.current.style.display = 'none'
        setSnapped(null)
        setBend(null)
        setSource(next)
        setPath(next)
        setSelected((selection) => (selection && selection.flat < anchorsOf(next).length ? selection : null))
        return
      }
    },
    [initial.selector, onClose],
  )

  useEffect(() => {
    alive.current = true
    void requestFrame(frame.id, 'tondo:path-editing', { selector: initial.selector })
    return () => {
      alive.current = false
      nudges.current?.end()
      cleanup.current?.()
      void requestFrame(frame.id, 'tondo:path-editing', { selector: null })
    }
  }, [frame.id, initial.selector])

  useEffect(() => {
    // A commit owns its readback. A second request here could finish
    // after the controls re-enable and replace the next gesture.
    if (busy.current) return
    nudges.current?.end(false)
    // Only invalidate the preview when its geometry or edit context changes.
    // A rename keeps the nudge timer and savePathEdit reads the latest revision.
    cleanup.current?.()
    cleanup.current = null
    void refresh(frame.id)
  }, [
    frame.id,
    frame.canvasId,
    frame.pageId,
    frame.html,
    frame.x,
    frame.y,
    frame.width,
    frame.height,
    frame.rotation,
    frame.hidden,
    frame.locked,
    refresh,
  ])

  useEffect(() => {
    const page = useStore.getState().activePageId
    const unsubscribe = useStore.subscribe((state) => {
      const current = state.canvas?.frames.find((f) => f.id === frame.id)
      if (
        state.canvas?.id !== frame.canvasId ||
        state.activePageId !== page ||
        !canEditOpenCanvas(state) ||
        state.tool !== 'select' ||
        !state.selectedIds.includes(frame.id) ||
        !current ||
        current.locked ||
        current.hidden
      )
        onClose()
    })
    const outside = (event: PointerEvent) => {
      if (event.button !== 0 || useStore.getState().panMode || (event.target as Element).closest('[data-path-editor]'))
        return
      onClose()
    }
    const blur = () => {
      cleanup.current?.()
      cleanup.current = null
      setPath(nudges.current?.path ?? source)
      nudges.current?.end()
      if (hover.current) hover.current.style.display = 'none'
      setBend(null)
      setSnapped(null)
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => {
      unsubscribe()
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blur)
    }
  }, [frame.id, frame.canvasId, onClose, source])

  async function commit(next: EditablePath) {
    nudges.current?.end(false)
    if (busy.current || !canEditOpenCanvas(useStore.getState()) || editablePathData(next) === editablePathData(source))
      return
    busy.current = true
    revision.current++
    setSaving(true)
    await savePathEdit(frame, source, next)
    if (alive.current) {
      await refresh(frame.id)
      setSaving(false)
    }
    busy.current = false
  }

  /** A path keeps at least one stroke of two anchors; a stroke that would
   *  fall under two goes as a whole when the path has others. */
  function canRemove(anchor: Anchor | undefined): boolean {
    if (!anchor) return false
    const subpath = path.subpaths[anchor.subpath]!
    return subpath.points.length > 2 || path.subpaths.length > 1
  }

  function removePoint() {
    if (!current || !canRemove(current) || busy.current) return
    const subpath = path.subpaths[current.subpath]!
    const next: EditablePath = {
      subpaths:
        subpath.points.length > 2
          ? path.subpaths.map((sp, s) =>
              s === current.subpath ? { ...sp, points: sp.points.filter((_, i) => i !== current.index) } : sp,
            )
          : path.subpaths.filter((_, s) => s !== current.subpath),
    }
    setSelected(null)
    setPath(next)
    void commit(next)
  }

  function toggleCurve(flat: number) {
    const anchor = anchors[flat]
    if (busy.current || !anchor) return
    const point = anchor.point
    const subpath = path.subpaths[anchor.subpath]!
    let next: PathPoint = { x: point.x, y: point.y }
    if (!point.handleIn && !point.handleOut) {
      const before = subpath.points[anchor.index - 1] ?? (subpath.closed ? subpath.points.at(-1)! : point)
      const after = subpath.points[anchor.index + 1] ?? (subpath.closed ? subpath.points[0]! : point)
      const tangent = { x: (after.x - before.x) / 6, y: (after.y - before.y) / 6 }
      if (!tangent.x && !tangent.y) tangent.x = 20
      next = { ...next, handleOut: tangent, handleIn: { x: -tangent.x, y: -tangent.y } }
    }
    const changed = replacePoint(path, anchor, next)
    setSelected({ flat })
    setPath(changed)
    void commit(changed)
  }

  const worldPoint = (clientX: number, clientY: number): Point => {
    const box = stage!.getBoundingClientRect()
    const viewport = useCamera.getState().viewport
    return {
      x: (clientX - box.left - viewport.x) / viewport.zoom,
      y: (clientY - box.top - viewport.y) / viewport.zoom,
    }
  }

  function changeSegment(target: SegmentTarget, delta?: Point): EditablePath {
    const { subpath, index, pair, at } = target
    const points = [...path.subpaths[subpath]!.points]
    const end = (index + 1) % points.length
    if (delta) {
      const [from, to] = bendSegment(...pair, at, localDelta(delta, matrix))
      points[index] = from
      points[end] = to
      const point = mapPathPoint(pointOnSegment(from, to, at), matrix)
      const before = mapPathPoint(pointOnSegment(...pair, at), matrix)
      setBend({ point, original: pair, delta: { x: point.x - before.x, y: point.y - before.y } })
    } else {
      const [from, mid, to] = splitSegment(...pair, at)
      points[index] = from
      points[end] = to
      points.splice(index + 1, 0, mid)
      setSelected({ flat: anchors.find((a) => a.subpath === subpath && a.index === index)!.flat + 1 })
    }
    return { subpaths: path.subpaths.map((sp, s) => (s === subpath ? { ...sp, points } : sp)) }
  }

  /** Arrow repeats preview locally. History waits for the burst, including
   *  an undo from a menu before the idle timer has elapsed. */
  function nudge(delta: Point) {
    if (!current || busy.current || cleanup.current) return
    const draft = nudges.current?.path ?? path
    const point = draft.subpaths[current.subpath]!.points[current.index]!
    const next = replacePoint(draft, current, moveControl(point, handle, delta, matrix, false, true))
    if (!nudges.current) {
      const mutation = beginMutation()
      void mutation.track(
        new Promise<void>((resolve) => {
          nudges.current = {
            path: next,
            timer: 0,
            end(save = true) {
              const burst = nudges.current!
              window.clearTimeout(burst.timer)
              nudges.current = null
              resolve()
              if (save && mutation.current()) void commit(burst.path)
            },
          }
        }),
      )
    }
    const burst = nudges.current!
    burst.path = next
    window.clearTimeout(burst.timer)
    burst.timer = window.setTimeout(burst.end, NUDGE_PAUSE_MS)
    if (hover.current) hover.current.style.display = 'none'
    setPath(next)
  }

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        isHandledKey(event) ||
        isMenuTarget(event.target) ||
        isModalTarget(event.target) ||
        isTypingTarget(event.target)
      )
        return
      // Walk even overlapping handles. At the ends, pass focus to the
      // toolbar so Tab can still leave the editor normally.
      if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey && !isControlTarget(event.target)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (cleanup.current) return
        const controls: Selection[] = []
        for (const { flat, point } of anchors) {
          controls.push({ flat })
          if (point.handleIn) controls.push({ flat, handle: 'handleIn' })
          if (point.handleOut) controls.push({ flat, handle: 'handleOut' })
        }
        const index = controls.findIndex((c) => c.flat === current?.flat && c.handle === handle)
        const next =
          index < 0 ? controls[event.shiftKey ? controls.length - 1 : 0] : controls[index + (event.shiftKey ? -1 : 1)]
        if (next) setSelected(next)
        else stage?.querySelector<HTMLButtonElement>('[data-path-editor] button:enabled')?.focus()
        return
      }
      if (isControlTarget(event.target) && !(event.target as Element).closest('[data-path-editor]')) {
        // Tab can leave the toolbar without ending the edit. Keep the canvas
        // from deleting the whole selection while the control has focus.
        if (isPointDelete(event)) event.preventDefault()
        return
      }
      const step = event.altKey ? 0.1 : event.shiftKey ? 10 : 1
      const direction = DIRECTIONS[event.key]
      if (direction && !event.metaKey && !event.ctrlKey) {
        event.preventDefault()
        event.stopImmediatePropagation()
        nudge({ x: direction.x * step, y: direction.y * step })
        return
      }
      const undoDrag = cleanup.current && matchesChord(event, { key: 'z', mod: true })
      if (event.key === 'Escape' || event.key === 'Enter' || undoDrag) {
        if (
          event.key === 'Enter' &&
          event.target instanceof HTMLButtonElement &&
          event.target.closest('[data-path-editor]')
        )
          return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (cleanup.current) {
          cleanup.current()
          cleanup.current = null
          setPath(nudges.current?.path ?? source)
          setSnapped(null)
          setBend(null)
          nudges.current?.end()
        } else if (event.key === 'Escape' && nudges.current) {
          nudges.current.end(false)
          setPath(source)
        } else {
          nudges.current?.end()
          onClose()
        }
      } else if (isPointDelete(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!event.repeat && !cleanup.current) removePoint()
      } else if ((event.ctrlKey || event.metaKey) && !cleanup.current) nudges.current?.end()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  function project(event: ReactPointerEvent, pair: [PathPoint, PathPoint]) {
    return segmentTarget(...pair, matrix, worldPoint(event.clientX, event.clientY))
  }

  function start(event: ReactPointerEvent<SVGElement>, target: SegmentTarget | { anchor: Anchor; handle?: Handle }) {
    if (event.button !== 0 || !event.isPrimary || gesture.pinching || useStore.getState().panMode) return
    event.preventDefault()
    event.stopPropagation()
    if (busy.current || cleanup.current) return
    if (hover.current) hover.current.style.display = 'none'
    if (nudges.current) window.clearTimeout(nudges.current.timer)
    if ('anchor' in target) setSelected({ flat: target.anchor.flat, handle: target.handle })
    else setSelected(null)
    setBend(null)
    const surface = event.currentTarget
    const pointerId = event.pointerId
    surface.setPointerCapture(pointerId)
    const others = anchors.map((a) => mapPathPoint(a.point, matrix))
    let next = path
    let moved = false
    const startX = event.clientX
    const startY = event.clientY
    const press = worldPoint(startX, startY)
    function stop() {
      cleanup.current?.()
      cleanup.current = null
      setSnapped(null)
      setBend(null)
    }
    function cancel() {
      stop()
      setPath(path)
      nudges.current?.end()
    }
    function move(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return cancel()
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < ('anchor' in target ? 2 : 4)) return
      moved = true
      const at = worldPoint(ev.clientX, ev.clientY)
      const delta = { x: at.x - press.x, y: at.y - press.y }
      if ('pair' in target) {
        next = changeSegment(target, ev.shiftKey ? axisLock(delta) : delta)
      } else {
        const { anchor, handle } = target
        const changed = moveControl(anchor.point, handle, delta, matrix, ev.shiftKey, ev.altKey)
        if (!handle) {
          const snap =
            ev.altKey || ev.shiftKey
              ? null
              : nearestPathAnchor(
                  others,
                  mapPathPoint(changed, matrix),
                  useCamera.getState().viewport.zoom,
                  anchor.flat,
                )
          setSnapped(snap)
          if (snap !== null) {
            changed.x = anchors[snap]!.point.x
            changed.y = anchors[snap]!.point.y
          }
        }
        next = replacePoint(path, anchor, changed)
      }
      setPath(next)
    }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return cancel()
      move(ev)
      stop()
      if (!moved && 'pair' in target) {
        next = changeSegment(target)
        setPath(next)
      }
      if (next !== path) void commit(next)
      else nudges.current?.end()
    }
    function cancelled(ev: PointerEvent) {
      if (ev.pointerId === pointerId) cancel()
    }
    cleanup.current = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancelled)
      surface.removeEventListener('lostpointercapture', cancelled)
      if (surface.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancelled)
    surface.addEventListener('lostpointercapture', cancelled)
  }

  if (!stage || !world) return null
  const segmentData = ([from, to]: [PathPoint, PathPoint]) =>
    editablePathData({ subpaths: [{ points: [from, to], closed: false }] })
  const coordinates = bend?.delta ?? (current && controlPosition(current.point, matrix, handle))
  const label =
    handle === 'handleIn'
      ? 'stage.pathHandleIncoming'
      : handle === 'handleOut'
        ? 'stage.pathHandleOutgoing'
        : 'stage.pathPoint'
  return (
    <>
      {createPortal(
        <svg
          data-path-editor
          className="pointer-events-none absolute top-0 left-0 z-30 overflow-visible"
          width={1}
          height={1}
        >
          <g transform={`matrix(${matrix.join(' ')})`}>
            <path
              d={editablePathData(path)}
              fill={source.paint.fill}
              stroke={source.paint.stroke}
              strokeWidth={source.paint.strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {bend?.original && (
              <path
                d={segmentData(bend.original)}
                fill="none"
                stroke="var(--brand)"
                style={{ strokeWidth: screenPx(1), strokeDasharray: `${screenPx(4)} ${screenPx(3)}` }}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {path.subpaths.map((subpath, s) =>
              segments(subpath).map((segment, i) => (
                <path
                  key={`${s}-${i}`}
                  data-path-segment={`${s}-${i}`}
                  className="pointer-events-auto cursor-pen-add active:cursor-grabbing"
                  d={segmentData(segment)}
                  fill="none"
                  stroke="transparent"
                  style={{ strokeWidth: screenPx(10) }}
                  vectorEffect="non-scaling-stroke"
                  onPointerMove={(e) => {
                    // Only the target moves. A glyph can have hundreds of other nodes.
                    const marker = hover.current
                    if (!marker || cleanup.current || busy.current || e.buttons || useStore.getState().panMode) return
                    const { point } = project(e, segment)
                    marker.setAttribute('cx', String(point.x))
                    marker.setAttribute('cy', String(point.y))
                    marker.style.display = 'block'
                  }}
                  onPointerLeave={() => {
                    if (hover.current) hover.current.style.display = 'none'
                  }}
                  onPointerDown={(e) => start(e, { subpath: s, index: i, pair: segment, at: project(e, segment).t })}
                />
              )),
            )}
          </g>
          <circle
            ref={hover}
            data-path-hover=""
            fill="white"
            stroke="var(--brand)"
            style={{ display: 'none', r: screenPx(4), strokeWidth: screenPx(1.5) }}
          />
          {bend && (
            <circle
              data-path-target=""
              cx={bend.point.x}
              cy={bend.point.y}
              fill="var(--brand)"
              stroke="var(--brand)"
              style={{ r: screenPx(4), strokeWidth: screenPx(1.5) }}
            />
          )}
          {anchors.map((anchor) => {
            const { point, flat } = anchor
            const at = mapPathPoint(point, matrix)
            return (
              <g key={flat}>
                {(['handleIn', 'handleOut'] as const).map((handle) => {
                  const vector = point[handle]
                  if (!vector || (!vector.x && !vector.y)) return null
                  const end = controlPosition(point, matrix, handle)
                  const active = selected?.flat === flat && selected.handle === handle
                  return (
                    <g key={handle}>
                      <line
                        x1={at.x}
                        y1={at.y}
                        x2={end.x}
                        y2={end.y}
                        stroke="var(--brand)"
                        style={{ strokeWidth: screenPx(0.75) }}
                      />
                      <circle
                        cx={end.x}
                        cy={end.y}
                        fill={active ? 'var(--brand)' : 'white'}
                        stroke="var(--brand)"
                        style={{ r: screenPx(active ? 4 : 2.5), strokeWidth: screenPx(1) }}
                      />
                      <circle
                        data-path-handle={`${flat}-${handle}`}
                        aria-label={t(handle === 'handleIn' ? 'stage.pathHandleIncoming' : 'stage.pathHandleOutgoing', {
                          n: flat + 1,
                        })}
                        className="pointer-events-auto cursor-handle hover:fill-brand/15"
                        cx={end.x}
                        cy={end.y}
                        style={{ r: screenPx(9) }}
                        fill="transparent"
                        onPointerDown={(e) => start(e, { anchor, handle })}
                      />
                    </g>
                  )
                })}
                <circle
                  cx={at.x}
                  cy={at.y}
                  fill={current === anchor && !handle ? 'var(--brand)' : 'white'}
                  stroke="var(--brand)"
                  style={{ r: screenPx(current === anchor ? 4 : 3), strokeWidth: screenPx(1.25) }}
                />
                <circle
                  data-path-edit-anchor={flat}
                  aria-label={t('stage.pathPoint', { n: flat + 1 })}
                  className="pointer-events-auto cursor-node hover:fill-brand/15"
                  cx={at.x}
                  cy={at.y}
                  style={{ r: screenPx(9) }}
                  fill="transparent"
                  onPointerDown={(e) => start(e, { anchor })}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    toggleCurve(flat)
                  }}
                />
                {snapped === flat && (
                  <circle
                    data-path-edit-snap
                    cx={at.x}
                    cy={at.y}
                    fill="none"
                    stroke="var(--brand)"
                    style={{ r: screenPx(7), strokeWidth: screenPx(0.75) }}
                  />
                )}
              </g>
            )
          })}
        </svg>,
        world,
      )}
      {createPortal(
        <div
          data-path-editor
          aria-busy={saving}
          className="absolute bottom-24 left-1/2 z-40 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-card bg-surface p-1.5 text-label text-ink shadow-float"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex min-w-0 items-center justify-center gap-2 px-2">
            {coordinates ? (
              <>
                <div className="flex flex-col">
                  <span className="font-medium" aria-live="polite">
                    {bend?.delta ? t('stage.bendPath') : current && t(label, { n: current.flat + 1 })}
                  </span>
                  {current && (
                    <span className="hidden text-caption text-ink-soft desktop:block">{t('stage.nudgePath')}</span>
                  )}
                </div>
                <span className="flex flex-wrap items-center justify-center gap-x-3 rounded-row bg-sub px-2 py-1 font-mono tabular-nums">
                  {(['x', 'y'] as const).map((axis) => (
                    <span key={axis} className="whitespace-nowrap">
                      <span className="mr-1 text-ink-soft">
                        {bend?.delta && 'Δ'}
                        {axis.toUpperCase()}
                      </span>
                      {Math.round(coordinates[axis] * 100) / 100}
                    </span>
                  ))}
                </span>
              </>
            ) : (
              <>
                <VectorIcon size="rail" className="shrink-0 text-brand" />
                <span className="text-ink-soft">{t('stage.pathHint')}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1">
            {current && (
              <>
                <Button variant="bare" size="sm" disabled={saving} onClick={() => toggleCurve(current.flat)}>
                  {current.point.handleIn || current.point.handleOut ? t('stage.makeCorner') : t('stage.makeCurve')}
                </Button>
                <IconButton
                  variant="danger"
                  disabled={saving || !canRemove(current)}
                  aria-label={t('stage.deletePoint')}
                  onClick={removePoint}
                >
                  <TrashIcon />
                </IconButton>
              </>
            )}
            <Button variant="primary" size="sm" onClick={onClose}>
              {t('stage.done')}
            </Button>
          </div>
          {saving && (
            <span role="status" className="sr-only">
              {t('stage.savingPath')}
            </span>
          )}
        </div>,
        stage,
      )}
    </>
  )
}
