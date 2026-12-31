import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { isCanvasElementHtml } from '../../shared/canvasPreview'
import { stageEdges, type StageEdge } from '../../shared/stagePreview'
import type { Frame } from '../../shared/types'
import { useCamera, type Viewport } from '../lib/camera'
import { viewportOrder } from '../lib/frameWindow'
import { isWebKit } from '../lib/layoutZoom'
import { useStore } from '../lib/store'
import { CAN_PARK, farOffscreen } from './use-parked-frames'

// A number is the maximum long edge of a full-artboard preview in pixels.
type FrameWindow = Map<string, 'live' | 'draft' | StageEdge>
// A pinned preview needs the frame controls and a document for hit testing.
export type FrameMode = 'live' | 'draft' | StageEdge | { preview: StageEdge }
const EMPTY: FrameWindow = new Map()

// A fitted page can put every document on screen at once. Limit both the number
// of runtimes and the number of large backing surfaces when that happens.
const MAX_LIVE = 8
const MAX_LARGE = 2
// Estimate the backing pixels of live documents at device density.
const MAX_LIVE_PIXELS = 16_000_000
const MAX_IMAGES = 8

// A WebContent process kill skips pagehide. On restoration keep that canvas
// preview-only until a frame is picked. A clean reload returns to normal.
// sessionStorage scopes recovery to this tab, without persisting design data.
const ACTIVE_CANVAS = 'tondo:mobile-active-canvas'

function useRecovery(mobile: boolean) {
  const id = useStore((s) => (mobile ? s.canvas?.id : undefined))
  const [interrupted] = useState(() => {
    try {
      return sessionStorage.getItem(ACTIVE_CANVAS)
    } catch {
      return null
    }
  })
  useLayoutEffect(() => {
    if (!id) return
    const mark = () => {
      try {
        sessionStorage.setItem(ACTIVE_CANVAS, id)
      } catch {
        // Private browsing can deny storage. The normal frame limits still apply.
      }
    }
    const clear = () => {
      try {
        if (sessionStorage.getItem(ACTIVE_CANVAS) === id) sessionStorage.removeItem(ACTIVE_CANVAS)
      } catch {
        // Storage may have become unavailable since opening the page.
      }
    }
    mark()
    window.addEventListener('pagehide', clear)
    window.addEventListener('pageshow', mark)
    return () => {
      window.removeEventListener('pagehide', clear)
      window.removeEventListener('pageshow', mark)
      clear()
    }
  }, [id])
  return id === interrupted
}

// Count at most nine sources, once per revision. Small artboards can
// reference the same full-resolution photos as a full-size design.
const imageCounts = new WeakMap<Frame, number>()
function imageCount(frame: Frame) {
  let count = imageCounts.get(frame)
  if (count !== undefined) return count
  count = 0
  const image = /<img\b|url\s*\(/gi
  while (count <= MAX_IMAGES && image.test(frame.html)) count++
  imageCounts.set(frame, count)
  return count
}

function exceedsBudget(frame: Frame, density: number, pixels = 0, images = 0) {
  const area = frame.width * frame.height
  return area > 4_000_000 || pixels + area * density ** 2 > MAX_LIVE_PIXELS || images + imageCount(frame) > MAX_IMAGES
}

function pinPreview(frame: Frame, density: number) {
  return isWebKit() && exceedsBudget(frame, density) && !isCanvasElementHtml(frame.html)
}

// Only an actual reduction in WebKit's backing density buys room. The
// camera transform alone (or the counter-zoom at high zoom) does not.
export function fitsPlayback(frame: Frame, divisor: number) {
  return divisor > 1 && !exceedsBudget(frame, (window.devicePixelRatio || 1) / divisor)
}

function frameWindow(
  frames: readonly Frame[],
  viewport: Viewport,
  size: { width: number; height: number },
  mobile: boolean,
  selected: string | null,
  thread: string | undefined,
  recovering: boolean,
  streams: readonly string[],
  drafts: ReadonlySet<string>,
  previous: FrameWindow,
  moving?: FrameWindow,
): FrameWindow {
  const result: FrameWindow = new Map()
  if (!size.width || !size.height) return result
  const visible = new Map<string, Frame>()
  const previews: Frame[] = []
  const density = window.devicePixelRatio || 1
  let large = 0
  let images = 0
  let pixels = 0
  let live = 0
  let pageFrames = 0
  function mount(f: Frame, preview = false) {
    // Pinned previews still need a document for layout and hit tests.
    // Count its resources before admitting any more live neighbours.
    if (preview) previews.push(f)
    else result.set(f.id, 'live')
    if (!mobile) return
    live++
    pixels += f.width * f.height * density ** 2
    if (f.width * f.height >= 500_000) large++
    images += imageCount(f)
  }
  for (const f of frames) {
    if (f.hidden) continue
    // A draft slot has neither a browsing context nor a decoded tile.
    if (!f.html && drafts.has(f.id) && f.id !== selected && f.id !== thread) {
      if (!farOffscreen(f, viewport, size, 0, mobile ? 0 : 0.5)) result.set(f.id, 'draft')
      continue
    }
    pageFrames++
    // Keep an edit and an open comment alive across a pan. Select All must
    // not opt the whole canvas back into live documents.
    if (f.id === selected || f.id === thread) {
      mount(f, mobile && pinPreview(f, density))
    } else if (!farOffscreen(f, viewport, size, 0, mobile ? 0 : 0.5)) {
      if (mobile) visible.set(f.id, f)
      else result.set(f.id, 'live')
    }
  }
  if (!mobile) return result
  // Keep the overview stable as an outer row crosses the viewport edge.
  const crowded = pageFrames > MAX_LIVE
  const streaming = new Set(streams)
  const ordered = viewportOrder([...visible.values()], viewport, size.width, size.height)
  // A small pan or a newly created neighbour can change the centre ranking.
  // Keep a live document while its centre is still in view. Streams, picks
  // and the resource limits retain priority over this preference.
  function priority(id: string) {
    if (streaming.has(id)) return 2
    if (previous.get(id) !== 'live') return 0
    const f = visible.get(id)!
    const x = viewport.x + (f.x + f.width / 2) * viewport.zoom
    const y = viewport.y + (f.y + f.height / 2) * viewport.zoom
    return x >= 0 && x <= size.width && y >= 0 && y <= size.height ? 1 : 0
  }
  ordered.sort((a, b) => priority(b) - priority(a))
  for (const id of ordered) {
    const f = visible.get(id)!
    const area = f.width * f.height
    const edge = Math.max(f.width, f.height) * viewport.zoom
    const overview = crowded && viewport.zoom < 0.5 && edge < 200 && !streaming.has(id)
    if (
      // A fling can sweep through many documents before any one boots.
      // Keep existing live frames within budget, and promote new ones once
      // the camera rests. A selection, comment or stream need not wait.
      (moving && moving.get(id) !== 'live' && !streaming.has(id)) ||
      recovering ||
      overview ||
      live >= MAX_LIVE ||
      (area >= 500_000 && large >= MAX_LARGE) ||
      exceedsBudget(f, density, pixels, images)
    ) {
      previews.push(f)
    } else mount(f)
  }
  const edges = stageEdges(previews, viewport.zoom * density)
  previews.forEach((f, index) => result.set(f.id, edges[index]!))
  return result
}

/** Start empty until the stage is measured. In particular, never mount the
 * entire page for one commit before the camera restores the saved view. */
export function useFrameWindow(
  stage: RefObject<HTMLElement | null>,
  frames: readonly Frame[],
  mobile: boolean,
  drafts: ReadonlySet<string>,
) {
  const enabled = mobile || !CAN_PARK
  const recovering = useRecovery(mobile)
  const selected = useStore((s) => (enabled ? s.selectedId : null))
  const thread = useStore((s) =>
    enabled && s.openCommentThreadId ? s.comments.find((c) => c.id === s.openCommentThreadId)?.frameId : undefined,
  )
  // Cursor point updates must not replan the entire page.
  const streams = useStore(useShallow((s) => (mobile ? Object.keys(s.streams) : [])))
  const [shown, setShown] = useState(EMPTY)
  // The moving window can briefly be empty or all previews. Remember the
  // last settled allocation so a return pan restores the same live slots.
  const settled = useRef(EMPTY)
  const settling = useRef(0)
  const refresh = useEffectEvent((width: number, height: number) => {
    const next = frameWindow(
      frames,
      useCamera.getState().viewport,
      { width, height },
      mobile,
      selected,
      thread,
      recovering,
      streams,
      drafts,
      settled.current,
      mobile && settling.current ? shown : undefined,
    )
    if (mobile && !settling.current && next.size) settled.current = next
    if (shown.size !== next.size || [...next].some(([id, mode]) => shown.get(id) !== mode)) setShown(next)
  })
  useEffect(() => {
    const el = stage.current
    if (!enabled || !el) return
    let width = el.clientWidth
    let height = el.clientHeight
    const resize = new ResizeObserver(([entry]) => {
      if (!entry) return
      width = entry.contentRect.width
      height = entry.contentRect.height
      refresh(width, height)
    })
    resize.observe(el)
    let raf = 0
    const off = useCamera.subscribe(() => {
      if (mobile) {
        window.clearTimeout(settling.current)
        // Shorter than the preview fetch debounce, so a quick camera
        // change never requests a JPEG for a soon-to-be-live document.
        settling.current = window.setTimeout(() => {
          settling.current = 0
          refresh(width, height)
        }, 75)
      }
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        refresh(width, height)
      })
    })
    return () => {
      off()
      window.clearTimeout(settling.current)
      settling.current = 0
      cancelAnimationFrame(raf)
      resize.disconnect()
    }
  }, [enabled, stage, mobile])
  useLayoutEffect(() => {
    const el = stage.current
    if (enabled && el) refresh(el.clientWidth, el.clientHeight)
  }, [enabled, stage, frames, mobile, selected, thread, recovering, streams, drafts])
  // Crossing into the phone layout enables windowing before the layout
  // effect measures the stage. Preserve the active documents in that
  // first commit too, or React destroys the open editor and its selection.
  return useMemo(() => {
    if (!enabled) return null
    let pinned: Map<string, FrameMode> | undefined
    for (const id of [selected, thread]) {
      if (!id) continue
      const mode = shown.get(id)
      const frame = frames.find((f) => f.id === id)
      const density = window.devicePixelRatio || 1
      if (mobile && frame && pinPreview(frame, density)) {
        // Selection can precede the layout effect by one commit. Never
        // bootstrap an unrestricted surface in that commit.
        const preview =
          typeof mode === 'number' ? mode : stageEdges([frame], useCamera.getState().viewport.zoom * density)[0]!
        pinned ??= new Map(shown)
        pinned.set(id, { preview })
      } else if (mode !== 'live') {
        pinned ??= new Map(shown)
        pinned.set(id, 'live')
      }
    }
    return pinned ?? shown
  }, [enabled, frames, mobile, shown, selected, thread])
}
