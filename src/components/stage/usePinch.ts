import { useEffect, type RefObject } from 'react'
import { gesture } from '../../lib/gesture'
import { useStore } from '../../lib/store'
import { useCamera } from '../../lib/camera'
import { MAX_ZOOM } from '../../lib/layoutZoom'

export function usePinch(ref: RefObject<HTMLDivElement | null>, minZoom: number) {
  /* touch: a two-finger pinch zooms around the fingers' midpoint and pans
     with it. iOS never maps a pinch onto ctrl+wheel the way desktop browsers
     do, so it needs its own listener — on touch events rather than pointers,
     because frames swallow pointerdown to start their own drag and a pinch
     must win regardless of what the fingers landed on. */
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let prev: { dist: number; x: number; y: number } | null = null
    let remaining: { x: number; y: number } | null = null

    /* pointerdown runs before touchstart. A second finger must not
       begin another edit, even if it lands on a grip or frame title. */
    function onDown(e: PointerEvent) {
      if (e.pointerType === 'touch' && !e.isPrimary) e.stopPropagation()
    }

    function pinchOf(touches: TouchList) {
      const rect = el!.getBoundingClientRect()
      const [a, b] = [touches[0], touches[1]]
      if (!a || !b) return null
      return {
        dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
        x: (a.clientX + b.clientX) / 2 - rect.left,
        y: (a.clientY + b.clientY) / 2 - rect.top,
      }
    }
    function onStart(e: TouchEvent) {
      if (e.touches.length < 2) return
      e.preventDefault()
      remaining = null
      prev = pinchOf(e.touches)
      gesture.pinching = true
    }
    function onMove(e: TouchEvent) {
      if (!prev || e.touches.length < 2) return
      e.preventDefault()
      const cur = pinchOf(e.touches)
      if (!cur) return
      const vp = useCamera.getState().viewport
      const zoom = Math.min(MAX_ZOOM, Math.max(minZoom, vp.zoom * (cur.dist / Math.max(1, prev.dist))))
      const scale = zoom / vp.zoom
      /* the world point under the previous midpoint stays under the new one */
      useStore.getState().setViewport({
        x: cur.x - (prev.x - vp.x) * scale,
        y: cur.y - (prev.y - vp.y) * scale,
        zoom,
      })
      prev = cur
    }
    /* Either finger can be the last one down. It may have started on
       an edit handle and never reached the stage's ordinary pan handler. */
    function continuePan(e: PointerEvent) {
      if (!remaining || e.pointerType !== 'touch') return
      const vp = useCamera.getState().viewport
      useStore.getState().setViewport({ ...vp, x: vp.x + e.clientX - remaining.x, y: vp.y + e.clientY - remaining.y })
      remaining = { x: e.clientX, y: e.clientY }
    }

    function reset() {
      prev = null
      remaining = null
      gesture.pinching = false
    }

    function onEnd(e: TouchEvent) {
      if (!gesture.pinching) return
      /* three fingers down and one lifts: the pair that remains may not be
         the pair being tracked, so measure it afresh instead of comparing
         it against the old pair's spread */
      if (e.touches.length >= 2) {
        prev = pinchOf(e.touches)
        return
      }
      const finger = e.touches[0]
      if (!finger) return reset()
      prev = null
      remaining = { x: finger.clientX, y: finger.clientY }
    }
    const events = new AbortController()
    const { signal } = events
    el.addEventListener('pointerdown', onDown, { capture: true, signal })
    el.addEventListener('touchstart', onStart, { passive: false, signal })
    el.addEventListener('touchmove', onMove, { passive: false, signal })
    window.addEventListener('touchend', onEnd, { capture: true, signal })
    window.addEventListener('touchcancel', onEnd, { capture: true, signal })
    window.addEventListener('pointermove', continuePan, { capture: true, signal })
    window.addEventListener('blur', reset, { signal })
    return () => {
      events.abort()
      reset()
    }
  }, [ref, minZoom])
}
