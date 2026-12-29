import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Frame } from '../../shared/types'
import type { ImageCropQuery } from '../frame-runtime/images'
import { matchesChord } from '../lib/actions/chords'
import { ACTIONS } from '../lib/actions/registry'
import { api } from '../lib/api'
import { queueDrawingSave } from '../lib/drawing'
import { handleCursor, movesWidth, RESIZE_CORNERS, RESIZE_EDGES, type ResizeHandle } from '../lib/elementResize'
import { derotateDelta, selectionBox } from '../lib/elementRotate'
import { requestFrame, styleElement, styleGesture } from '../lib/frameBridge'
import { gesture } from '../lib/gesture'
import { commitVersionedFrame } from '../lib/frameMutations'
import { useT } from '../lib/i18n'
import {
  MAX_CROP_ZOOM,
  clampImagePan,
  cropToShellPatch,
  cropToStylePatch,
  cropZoomFactor,
  sliderToZoom,
  snapPanToCenter,
  zoomToSlider,
  imageShellBox,
  initialCropImageRect,
  resizeCropBox,
  resizeCropImage,
  zoomCropImage,
  type Rect,
  type Size,
} from '../lib/imageCrop'
import { isControlTarget, isMenuTarget, isModalTarget, isTypingTarget, pressedKey } from '../lib/keys'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { Button } from './ui/button'
import { NumberField } from './ui/property-field'
import { Slider } from './ui/slider'

export interface ImageCropSource {
  selector: string
  kind: 'shell' | 'img' | 'background'
  runtimeKind: 'img' | 'background'
  /** Preserves `object-fit: fill` for squished standalone image shells. */
  shellFit: 'cover' | 'fill'
  /** The immutable frame at opening. A shell crop also depends on its canvas geometry. */
  openingFrame: Frame
  src: string
  rect: Rect
  box: Size
  boxInset: { top: number; right: number; bottom: number; left: number }
  rotation: number
  borderRadius: string
  opacity: number
  natural: Size
  initialBox: Rect
  initialImage: Rect
}

const PROBE_TIMEOUT_MS = 3000
const HAIRLINE = 'calc(1px / var(--zoom, 1))'
const GRIP_SIZE = 'calc(8px / var(--zoom, 1))'
const EDGE_HIT = 'calc(8px / var(--zoom, 1))'
const CROP_BAR_LONG = 'calc(14px / var(--zoom, 1))'
const CROP_BAR_THICK = 'calc(2px / var(--zoom, 1))'
const CROP_CORNER_ARM = 'calc(10px / var(--zoom, 1))'
/** screen px within which a panned picture's centre snaps to the crop box's */
const SNAP_PX = 6
const CROP_CORNER_HIT = 'calc(18px / var(--zoom, 1))'
const HANDLE_CORNER_CLASS =
  'pointer-events-auto absolute touch-none bg-white shadow-[0_0_0_calc(1.5px/var(--zoom,1))_var(--brand)]'

function loadNaturalSize(src: string, fallback: Size): Promise<Size> {
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    const finish = (size: Size) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      img.onload = null
      img.onerror = null
      resolve(size)
    }
    const timer = window.setTimeout(() => finish(fallback), PROBE_TIMEOUT_MS)
    img.onload = () =>
      finish(
        img.naturalWidth > 0 && img.naturalHeight > 0
          ? { width: img.naturalWidth, height: img.naturalHeight }
          : fallback,
      )
    img.onerror = () => finish(fallback)
    img.src = src
    if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      finish({ width: img.naturalWidth, height: img.naturalHeight })
    }
  })
}

/** Query the live frame for an image crop target (at a double-click point or selector). */
export async function loadImageCrop(frame: Frame, where: ImageCropQuery): Promise<ImageCropSource | null> {
  const reply = await requestFrame(frame.id, 'tondo:image-crop-target', where)
  const hit = reply?.hit
  if (!hit || !hit.src) return null

  const shellBox = hit.kind === 'img' ? imageShellBox(frame.html, frame) : null
  const kind: ImageCropSource['kind'] = shellBox ? 'shell' : hit.kind
  const shellFit: 'cover' | 'fill' = shellBox?.fit === 'fill' ? 'fill' : 'cover'
  const rect: Rect = shellBox ? { x: 0, y: 0, width: frame.width, height: frame.height } : hit.rect
  const box: Size = shellBox ? { width: frame.width, height: frame.height } : hit.box
  const boxInset = shellBox ? { top: 0, right: 0, bottom: 0, left: 0 } : hit.boxInset
  const paintedBox: Size = {
    width: Math.max(1, box.width - boxInset.left - boxInset.right),
    height: Math.max(1, box.height - boxInset.top - boxInset.bottom),
  }
  const rotation = shellBox ? 0 : hit.rotation
  const natural =
    hit.naturalWidth && hit.naturalHeight
      ? { width: hit.naturalWidth, height: hit.naturalHeight }
      : await loadNaturalSize(hit.src, paintedBox)
  const initialBox: Rect = { x: 0, y: 0, width: paintedBox.width, height: paintedBox.height }
  const initialImage = initialCropImageRect({
    kind,
    box: paintedBox,
    natural,
    size: hit.size,
    repeat: hit.repeat,
    position: hit.position,
    viewBox: hit.viewBox,
    shellBox,
  })
  return {
    selector: hit.selector,
    kind,
    runtimeKind: hit.kind,
    shellFit,
    openingFrame: frame,
    src: hit.src,
    rect,
    box,
    boxInset,
    rotation,
    borderRadius: hit.borderRadius,
    opacity: hit.opacity,
    natural,
    initialBox,
    initialImage,
  }
}

function matchesCropSource(initial: ImageCropSource, current: Frame) {
  const opening = initial.openingFrame
  if (current.html !== opening.html) return false
  if (initial.kind !== 'shell') return true
  // A proportional resize changes the shell without changing a single percentage in its HTML.
  return (
    current.width === opening.width &&
    current.height === opening.height &&
    current.x === opening.x &&
    current.y === opening.y &&
    (current.rotation ?? 0) === (opening.rotation ?? 0)
  )
}

async function saveShellCrop(
  initial: ImageCropSource,
  box: Rect,
  image: Rect,
  errorText: string,
  changedText: string,
): Promise<void> {
  const frame = initial.openingFrame
  await queueDrawingSave(
    frame.canvasId,
    async (session) => {
      const state = useStore.getState()
      const canvas =
        !session.disposed && state.canvas?.id === frame.canvasId ? state.canvas : await api.getCanvas(frame.canvasId)
      const latest = canvas.frames.find((f) => f.id === frame.id)
      if (!latest || latest.locked || latest.hidden) return
      if (!matchesCropSource(initial, latest)) {
        throw new Error(changedText)
      }
      const patch = cropToShellPatch(latest, box, image, initial.shellFit)
      await commitVersionedFrame(latest, patch, session)
    },
    errorText,
  )
}

interface CropDraft {
  box: Rect
  image: Rect
  // The visible image may be clamped at minimum zoom. Keep its unclamped focal point too.
  zoomOrigin: Rect
}

function openingCrop(initial: ImageCropSource): CropDraft {
  return { box: initial.initialBox, image: initial.initialImage, zoomOrigin: initial.initialImage }
}

const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

function sameRect(a: Rect, b: Rect) {
  return (
    Math.abs(a.x - b.x) < 0.001 &&
    Math.abs(a.y - b.y) < 0.001 &&
    Math.abs(a.width - b.width) < 0.001 &&
    Math.abs(a.height - b.height) < 0.001
  )
}

function handlePos(handle: ResizeHandle): { left: string; top: string } {
  return {
    left: handle.includes('w') ? '0%' : handle.includes('e') ? '100%' : '50%',
    top: handle.includes('n') ? '0%' : handle.includes('s') ? '100%' : '50%',
  }
}

/** Interactive Figma-style crop overlay: full picture faded around the box,
 *  drag to pan, handles to resize/crop, Enter or click outside applies as one
 *  undo step, Esc cancels. */
export function ImageCropEditor({
  frame,
  initial,
  onClose,
}: {
  frame: Frame
  initial: ImageCropSource
  onClose: () => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(() => openingCrop(initial))
  const { box: boxRect, image: imageRect } = draft
  const [activeDrag, setActiveDrag] = useState<'pan' | 'image' | 'box' | null>(null)
  const [snapped, setSnapped] = useState({ x: false, y: false })
  const [saving, setSaving] = useState(false)

  const draftRef = useRef(draft)
  const redo = useRef<CropDraft | null>(null)
  const controls = useRef<HTMLDivElement>(null)
  const closedRef = useRef(false)
  const cleanupDragRef = useRef<(() => void) | null>(null)

  const stage = document.querySelector<HTMLElement>('.stage')
  // A squished shell or an explicitly stretched background scales in its drawn proportions.
  const proportions = initial.initialImage
  const screenTurn = initial.rotation + (frame.rotation ?? 0)

  const restoreCrop = useCallback((next: CropDraft, pendingRedo: CropDraft | null = null) => {
    draftRef.current = next
    redo.current = pendingRedo
    setDraft(next)
  }, [])

  const updateCrop = useCallback(
    (box: Rect, image: Rect, zoomOrigin = image) => {
      if (sameRect(box, draftRef.current.box) && sameRect(image, draftRef.current.image)) return
      restoreCrop({ box, image, zoomOrigin })
    },
    [restoreCrop],
  )

  const cancelAndClose = useCallback(() => {
    if (closedRef.current) return
    closedRef.current = true
    cleanupDragRef.current?.()
    cleanupDragRef.current = null
    onClose()
  }, [onClose])

  const applyAndClose = useCallback(async () => {
    if (closedRef.current) return
    closedRef.current = true
    cleanupDragRef.current?.()
    cleanupDragRef.current = null
    const { box, image } = draftRef.current
    if (sameRect(box, initial.initialBox) && sameRect(image, initial.initialImage)) {
      onClose()
      return
    }
    setSaving(true)
    try {
      const state = useStore.getState()
      const latest = state.canvas?.frames.find((f) => f.id === frame.id)
      if (
        !canEditOpenCanvas(state) ||
        !latest ||
        latest.locked ||
        latest.hidden ||
        !matchesCropSource(initial, latest)
      ) {
        useStore.getState().pushNotice(t('inspector.imageDesignChanged'))
        return
      }
      if (initial.kind === 'shell') {
        await saveShellCrop(initial, box, image, t('stage.cropSaveFailed'), t('inspector.imageDesignChanged'))
      } else {
        // Restore any temporarily hidden inline background before inspecting/editing styles.
        await requestFrame(frame.id, 'tondo:crop-editing', { selector: null })
        const live = await requestFrame(frame.id, 'tondo:image-crop-target', { selector: initial.selector })
        const hit = live?.hit
        if (!hit || hit.kind !== initial.runtimeKind || hit.src !== initial.src) {
          useStore.getState().pushNotice(t('inspector.imageDesignChanged'))
          return
        }
        const patch = cropToStylePatch(initial.kind, box, image, initial.natural)
        await styleGesture(frame.id, initial.selector, 'begin')
        await styleElement(frame.id, initial.selector, patch)
        await styleGesture(frame.id, initial.selector, 'commit')
      }
    } catch (err) {
      console.error(err)
      useStore.getState().pushNotice(t('stage.cropSaveFailed'))
    } finally {
      await requestFrame(frame.id, 'tondo:crop-editing', { selector: null })
      onClose()
    }
  }, [frame, initial, onClose, t])

  useEffect(() => {
    controls.current?.focus({ preventScroll: true })
    void requestFrame(frame.id, 'tondo:crop-editing', { selector: initial.selector, kind: initial.runtimeKind })
    return () => {
      cleanupDragRef.current?.()
      cleanupDragRef.current = null
      void requestFrame(frame.id, 'tondo:crop-editing', { selector: null })
    }
  }, [frame.id, initial.selector, initial.runtimeKind])

  useEffect(() => {
    const page = useStore.getState().activePageId
    const checkSource = () => {
      const state = useStore.getState()
      const current = state.canvas?.frames.find((f) => f.id === frame.id)
      if (
        state.canvas?.id !== frame.canvasId ||
        state.activePageId !== page ||
        state.tool !== 'select' ||
        !canEditOpenCanvas(state) ||
        !current ||
        current.locked ||
        current.hidden ||
        !matchesCropSource(initial, current)
      ) {
        cancelAndClose()
      }
    }
    checkSource()
    const unsubscribe = useStore.subscribe(checkSource)
    const onOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        useStore.getState().panMode ||
        (event.target as Element | null)?.closest('[data-crop-editor]')
      ) {
        return
      }
      // Commit a typed zoom before the outside press saves the draft.
      if (document.activeElement instanceof HTMLInputElement && controls.current?.contains(document.activeElement)) {
        document.activeElement.blur()
      }
      void applyAndClose()
    }
    // Native cut and paste bypass the action registry. Leave text edits to the field.
    const onClipboardEdit = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || isModalTarget(event.target) || isMenuTarget(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (event.isComposing || isModalTarget(target) || isMenuTarget(target) || closedRef.current) return
      const bar = controls.current
      const inBar = target instanceof Element && bar?.contains(target)
      if (!inBar && isTypingTarget(target)) return
      const claim = () => {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      if (event.key === 'Tab' && bar && !event.ctrlKey && !event.metaKey && !event.altKey) {
        claim()
        const fields = [...bar.querySelectorAll<HTMLElement>('input:enabled, button:enabled')]
        const index = fields.findIndex((field) => field === target)
        const next = event.shiftKey ? (fields[index - 1] ?? fields.at(-1)) : (fields[index + 1] ?? fields[0])
        next?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Escape') {
        claim()
        cancelAndClose()
        return
      }
      // A typed percentage commits on Enter. Buttons keep native activation.
      const range = target instanceof HTMLInputElement && target.type === 'range'
      if (isTypingTarget(target) && !range) return
      // A toolbar can take focus without a pointer press. Keep destructive keys and
      // history away from the underlying selection until the crop closes.
      const key = pressedKey(event)
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey
      if (event.key === 'Delete' || event.key === 'Backspace' || (mod && key === 'x')) {
        claim()
        return
      }
      // The pending crop is one edit. Undo and redo stay inside it until Save.
      if (mod && (key === 'z' || key === 'y')) {
        claim()
        cleanupDragRef.current?.()
        if (key === 'y' || event.shiftKey) {
          if (redo.current) restoreCrop(redo.current)
        } else if (!redo.current) {
          restoreCrop(openingCrop(initial), draftRef.current)
        }
        return
      }
      // Reserve all canvas edits (including Paste to Replace) without taking view shortcuts.
      if (
        ACTIONS.some(
          (action) => action.edit && !action.hintOnly && action.keys?.some((chord) => matchesChord(event, chord)),
        )
      ) {
        claim()
        return
      }
      if (!inBar && isControlTarget(target)) return
      if (event.key === 'Enter' && !(target instanceof HTMLButtonElement)) {
        claim()
        void applyAndClose()
        return
      }
      const arrow = Object.hasOwn(NUDGE, event.key) ? NUDGE[event.key] : undefined
      if (!arrow || range || event.ctrlKey || event.metaKey || event.altKey) return
      claim()
      if (cleanupDragRef.current) return
      const step = event.shiftKey ? 10 : 1
      const { dx, dy } = derotateDelta({ dx: arrow[0] * step, dy: arrow[1] * step }, screenTurn)
      const { image, box } = draftRef.current
      updateCrop(box, clampImagePan({ ...image, x: image.x + dx, y: image.y + dy }, box))
    }
    window.addEventListener('pointerdown', onOutsidePointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('cut', onClipboardEdit, true)
    window.addEventListener('paste', onClipboardEdit, true)
    return () => {
      unsubscribe()
      window.removeEventListener('pointerdown', onOutsidePointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('cut', onClipboardEdit, true)
      window.removeEventListener('paste', onClipboardEdit, true)
    }
  }, [frame.id, frame.canvasId, initial, applyAndClose, cancelAndClose, restoreCrop, updateCrop, screenTurn])

  function startDrag(event: ReactPointerEvent, mode: 'pan' | 'image' | 'box', handle?: ResizeHandle) {
    if (
      saving ||
      closedRef.current ||
      event.button !== 0 ||
      !event.isPrimary ||
      gesture.pinching ||
      useStore.getState().panMode
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    cleanupDragRef.current?.()
    controls.current?.focus({ preventScroll: true })
    const target = event.currentTarget
    const pointerId = event.pointerId
    if (target.setPointerCapture) target.setPointerCapture(pointerId)
    const startX = event.clientX
    const startY = event.clientY
    const start = draftRef.current
    const { box: startBox, image: startImage } = start
    const startRedo = redo.current
    const restoreStart = () => restoreCrop(start, startRedo)
    setActiveDrag(mode)

    const stop = () => {
      cleanupDragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      target.removeEventListener('lostpointercapture', onCancel)
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
      setActiveDrag(null)
      setSnapped({ x: false, y: false })
    }

    const applyMove = (ev: PointerEvent) => {
      // A tap must not snap a carefully nudged picture back to centre.
      if (ev.clientX === startX && ev.clientY === startY) {
        restoreStart()
        setSnapped({ x: false, y: false })
        return
      }
      const zoom = useCamera.getState().viewport.zoom
      const delta = derotateDelta({ dx: (ev.clientX - startX) / zoom, dy: (ev.clientY - startY) / zoom }, screenTurn)
      if (mode === 'pan') {
        const moved = clampImagePan({ ...startImage, x: startImage.x + delta.dx, y: startImage.y + delta.dy }, startBox)
        /* Alt lets the picture pass its centre freely, as it bypasses every other snap */
        const snap = snapPanToCenter(moved, startBox, ev.altKey ? -1 : SNAP_PX / zoom)
        setSnapped({ x: snap.x, y: snap.y })
        updateCrop(startBox, snap.image)
      } else if (mode === 'image' && handle) {
        const nextImage = resizeCropImage(handle, startImage, startBox, proportions, delta, {
          fromCenter: ev.altKey,
        })
        updateCrop(startBox, nextImage)
      } else if (mode === 'box' && handle) {
        const nextBox = resizeCropBox(handle, startBox, startImage, delta)
        updateCrop(nextBox, startImage)
      }
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return onCancel(ev)
      applyMove(ev)
    }
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      if (gesture.pinching) return onCancel(ev)
      applyMove(ev)
      stop()
    }
    const onCancel = (ev: Event) => {
      if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return
      restoreStart()
      stop()
    }

    cleanupDragRef.current = stop
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    target.addEventListener('lostpointercapture', onCancel)
  }

  function setZoom(factor: number) {
    if (closedRef.current) return
    // Zooming out may clamp a subject at the edge. Zooming back must recover it.
    const { box, zoomOrigin } = draftRef.current
    updateCrop(box, zoomCropImage(zoomOrigin, box, proportions, factor), zoomOrigin)
  }

  const zoomFactor = cropZoomFactor(imageRect, boxRect, proportions)
  const zoomPercent = Math.round(zoomFactor * 100)
  const place = selectionBox(initial.rect, initial.rotation, initial.box)

  return (
    <>
      <div data-crop-editor="" className="pointer-events-none absolute z-[10]" style={place}>
        <div
          className="pointer-events-none absolute"
          style={{
            left: initial.boxInset.left,
            top: initial.boxInset.top,
            width: initial.initialBox.width,
            height: initial.initialBox.height,
          }}
        >
          {/* Faded full picture visible outside the crop box */}
          <div
            data-crop-faded=""
            className="pointer-events-auto absolute touch-none select-none cursor-grab active:cursor-grabbing"
            style={{
              left: imageRect.x,
              top: imageRect.y,
              width: imageRect.width,
              height: imageRect.height,
            }}
            onPointerDown={(e) => startDrag(e, 'pan')}
          >
            <img
              src={initial.src}
              alt=""
              draggable={false}
              className="pointer-events-none block size-full max-w-none select-none"
              style={{ opacity: 0.35 * initial.opacity }}
            />
            <div
              className="pointer-events-none absolute inset-0 border-dashed border-brand"
              style={{ borderWidth: HAIRLINE, opacity: 0.7 }}
            />
          </div>

          {/* Clipped active crop box showing the visible portion at full opacity */}
          <div
            data-crop-box=""
            className="pointer-events-auto absolute touch-none select-none overflow-hidden cursor-grab active:cursor-grabbing"
            style={{
              left: boxRect.x,
              top: boxRect.y,
              width: boxRect.width,
              height: boxRect.height,
              borderRadius: initial.borderRadius,
            }}
            onPointerDown={(e) => startDrag(e, 'pan')}
          >
            <img
              src={initial.src}
              alt=""
              draggable={false}
              className="pointer-events-none absolute block max-w-none select-none"
              style={{
                left: imageRect.x - boxRect.x,
                top: imageRect.y - boxRect.y,
                width: imageRect.width,
                height: imageRect.height,
                opacity: initial.opacity,
              }}
            />
            {activeDrag && (
              <div className="pointer-events-none absolute inset-0" data-crop-grid="">
                <div className="absolute inset-x-0 top-1/3 h-px bg-white/60 shadow-pop" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-white/60 shadow-pop" />
                <div className="absolute inset-y-0 left-1/3 w-px bg-white/60 shadow-pop" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-white/60 shadow-pop" />
              </div>
            )}
          </div>

          {/* Crisp border around the visible crop box */}
          <div
            className="pointer-events-none absolute border-dashed border-brand"
            style={{
              left: boxRect.x,
              top: boxRect.y,
              width: boxRect.width,
              height: boxRect.height,
              borderRadius: initial.borderRadius,
              borderWidth: HAIRLINE,
            }}
          />

          {/* Centre lines, while a panned picture is snapped to the box's centre */}
          {activeDrag === 'pan' && (snapped.x || snapped.y) && (
            <div
              data-crop-snap=""
              className="pointer-events-none absolute"
              style={{ left: boxRect.x, top: boxRect.y, width: boxRect.width, height: boxRect.height }}
            >
              {snapped.x && (
                <div
                  data-crop-snap-line="x"
                  className="absolute inset-y-0 left-1/2 -translate-x-1/2 bg-accent-ink"
                  style={{ width: HAIRLINE }}
                />
              )}
              {snapped.y && (
                <div
                  data-crop-snap-line="y"
                  className="absolute inset-x-0 top-1/2 -translate-y-1/2 bg-accent-ink"
                  style={{ height: HAIRLINE }}
                />
              )}
            </div>
          )}

          {/* Full-image handles: scale the picture proportionally (zoom in/out) */}
          <div
            className="pointer-events-none absolute"
            style={{ left: imageRect.x, top: imageRect.y, width: imageRect.width, height: imageRect.height }}
          >
            {initial.kind !== 'shell' &&
              RESIZE_EDGES.map((handle) => {
                const horizontal = !movesWidth(handle)
                const pos = handlePos(handle)
                return (
                  <div
                    key={handle}
                    data-crop-image-handle={handle}
                    aria-label={t('stage.cropImageHandle')}
                    className="pointer-events-auto absolute touch-none"
                    style={{
                      left: pos.left,
                      top: pos.top,
                      width: horizontal ? '100%' : EDGE_HIT,
                      height: horizontal ? EDGE_HIT : '100%',
                      transform: 'translate(-50%, -50%)',
                      cursor: handleCursor(handle),
                    }}
                    onPointerDown={(e) => startDrag(e, 'image', handle)}
                  />
                )
              })}
            {RESIZE_CORNERS.map((handle) => {
              const pos = handlePos(handle)
              return (
                <div
                  key={handle}
                  data-crop-image-handle={handle}
                  aria-label={t('stage.cropImageHandle')}
                  className={HANDLE_CORNER_CLASS}
                  style={{
                    left: pos.left,
                    top: pos.top,
                    width: GRIP_SIZE,
                    height: GRIP_SIZE,
                    transform: 'translate(-50%, -50%)',
                    cursor: handleCursor(handle),
                  }}
                  onPointerDown={(e) => startDrag(e, 'image', handle)}
                />
              )
            })}
          </div>

          {/* Standalone image shell: 4 edge bars + 4 L-shaped corner brackets to resize the crop box itself */}
          {initial.kind === 'shell' && (
            <div
              className="pointer-events-none absolute"
              style={{ left: boxRect.x, top: boxRect.y, width: boxRect.width, height: boxRect.height }}
            >
              {RESIZE_EDGES.map((handle) => {
                const horizontal = !movesWidth(handle)
                const pos = handlePos(handle)
                return (
                  <div
                    key={handle}
                    data-crop-box-handle={handle}
                    aria-label={t('stage.cropBoxHandle')}
                    className="pointer-events-auto absolute touch-none bg-ink shadow-[0_0_0_calc(1px/var(--zoom,1))_white]"
                    style={{
                      left: pos.left,
                      top: pos.top,
                      width: horizontal ? CROP_BAR_LONG : CROP_BAR_THICK,
                      height: horizontal ? CROP_BAR_THICK : CROP_BAR_LONG,
                      transform: 'translate(-50%, -50%)',
                      cursor: handleCursor(handle),
                    }}
                    onPointerDown={(e) => startDrag(e, 'box', handle)}
                  />
                )
              })}
              {RESIZE_CORNERS.map((handle) => {
                const pos = handlePos(handle)
                const isWest = handle.includes('w')
                const isNorth = handle.includes('n')
                return (
                  <div
                    key={handle}
                    data-crop-box-handle={handle}
                    aria-label={t('stage.cropBoxHandle')}
                    className="pointer-events-auto absolute touch-none"
                    style={{
                      left: pos.left,
                      top: pos.top,
                      width: CROP_CORNER_HIT,
                      height: CROP_CORNER_HIT,
                      transform: 'translate(-50%, -50%)',
                      cursor: handleCursor(handle),
                    }}
                    onPointerDown={(e) => startDrag(e, 'box', handle)}
                  >
                    {/* one square-cut angle, its corner on the box's: drawn for the north-west and mirrored */}
                    <svg
                      aria-hidden
                      viewBox="0 0 10 10"
                      className="pointer-events-none absolute overflow-visible"
                      style={{
                        left: '50%',
                        top: '50%',
                        width: CROP_CORNER_ARM,
                        height: CROP_CORNER_ARM,
                        transformOrigin: '10% 10%',
                        transform: `translate(-10%, -10%) scale(${isWest ? 1 : -1}, ${isNorth ? 1 : -1})`,
                      }}
                    >
                      <path d="M1 10.5V1H10.5" fill="none" stroke="white" strokeWidth={3} />
                      <path d="M1 10V1H10" fill="none" stroke="var(--ink)" strokeWidth={2} />
                    </svg>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {stage &&
        createPortal(
          <div
            data-crop-editor=""
            ref={controls}
            role="group"
            aria-label={t('inspector.cropImage')}
            tabIndex={-1}
            className="absolute bottom-24 left-1/2 z-40 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-control bg-surface py-1.5 pr-1.5 pl-3 xs:gap-2 text-label text-ink shadow-pop outline-none"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="hidden shrink-0 pr-1 font-medium xs:block">
              {saving ? t('stage.saving') : t('inspector.cropImage')}
            </span>
            <Slider
              label={t('stage.cropZoom')}
              className="min-w-0 flex-initial rounded-row has-focus-visible:ring-2 has-focus-visible:ring-brand phone:h-9"
              valueText={`${zoomPercent}%`}
              value={zoomToSlider(zoomFactor)}
              disabled={saving}
              onValueChange={(share) => setZoom(sliderToZoom(share))}
            />
            <NumberField
              label={t('stage.cropZoom')}
              className="w-16 flex-none phone:h-9 phone:w-18"
              value={zoomPercent}
              unit="%"
              min={100}
              max={MAX_CROP_ZOOM * 100}
              disabled={saving}
              onCommit={(percent) => setZoom(percent / 100)}
            />
            <span aria-hidden className="hidden h-5 w-px bg-line xs:block" />
            <Button
              variant="ghost"
              size="sm"
              className="phone:h-9 max-xs:px-2"
              disabled={saving}
              onClick={cancelAndClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              className="phone:h-9 max-xs:px-2"
              disabled={saving}
              onClick={() => void applyAndClose()}
            >
              {t('common.save')}
            </Button>
          </div>,
          stage,
        )}
    </>
  )
}
