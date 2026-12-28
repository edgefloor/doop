import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useCamera, type Viewport } from '../lib/camera'
import { MIN_ZOOM } from '../lib/layoutZoom'
import { selectionBounds } from '../lib/selectionBounds'
import { useStore } from '../lib/store'
import { fitBox, type WorldBox } from '../lib/viewFit'

// A footer often occupies exactly the space above the drawing tools.
// Move the bar to the other edge, leaving the artwork in place.
function placeBar(panel: HTMLElement, box: WorldBox) {
  function place() {
    const { viewport } = useCamera.getState()
    const bottom = (box.y + box.height) * viewport.zoom + viewport.y
    const top = box.y * viewport.zoom + viewport.y
    panel.toggleAttribute('data-above', bottom > window.innerHeight - 132 && top > 174)
  }
  place()
  const off = useCamera.subscribe(place)
  window.addEventListener('resize', place)
  return () => {
    off()
    window.removeEventListener('resize', place)
    panel.removeAttribute('data-above')
  }
}

interface DetailView {
  start: Viewport
  current: Viewport
}

function fitAbove(panel: HTMLElement, box: WorldBox, view: DetailView) {
  function resize() {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && panel.contains(field)) field.scrollIntoView({ block: 'nearest' })
    if (useCamera.getState().viewport !== view.current) return
    const height = panel.getBoundingClientRect().top
    const top = Math.max(56, window.visualViewport?.offsetTop ?? 0)
    if (height - top < 24) return
    view.current = fitBox(
      box,
      { width: window.innerWidth, height },
      { top, bottom: 0, left: 0, right: 0 },
      { min: MIN_ZOOM, max: Math.max(view.start.zoom, 1.5) },
      Math.min(24, (height - top) / 5),
    )
    useStore.getState().setViewport(view.current, 'detail')
  }
  const observer = new ResizeObserver(resize)
  observer.observe(panel)
  const viewport = window.visualViewport
  viewport?.addEventListener('resize', resize)
  viewport?.addEventListener('scroll', resize)
  return () => {
    observer.disconnect()
    viewport?.removeEventListener('resize', resize)
    viewport?.removeEventListener('scroll', resize)
  }
}

/** Refit when a label grows. Closing returns to the composition unless
 * the person has moved the view themselves. */
export function useMobileDetail(
  panel: RefObject<HTMLElement | null>,
  frameId: string,
  html: string,
  selector: string,
  expanded: boolean,
) {
  const view = useRef<DetailView | null>(null)
  useLayoutEffect(() => {
    if (!expanded) return
    const state = useStore.getState()
    const start = useCamera.getState().viewport
    const detail = { start, current: start }
    view.current = detail
    return () => {
      view.current = null
      if (
        detail.current !== start &&
        useCamera.getState().viewport === detail.current &&
        useStore.getState().activePageId === state.activePageId
      )
        state.setViewport(start)
    }
  }, [expanded, frameId, selector])

  useLayoutEffect(() => {
    const el = panel.current
    const frame = useStore.getState().canvas?.frames.find((f) => f.id === frameId)
    if (!el || !frame || !html) return
    let cancelled = false
    let off: (() => void) | undefined
    void selectionBounds(frame, [selector]).then((box) => {
      if (cancelled || !box) return
      off = expanded && view.current ? fitAbove(el, box, view.current) : placeBar(el, box)
    })
    return () => {
      cancelled = true
      off?.()
    }
  }, [panel, frameId, html, selector, expanded])
}
