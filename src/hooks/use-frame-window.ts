import { useEffect, useEffectEvent, useLayoutEffect, useState, type RefObject } from 'react'
import type { Frame } from '../../shared/types'
import { useCamera, type Viewport } from '../lib/camera'
import { viewportOrder } from '../lib/frameWindow'
import { useStore } from '../lib/store'
import { CAN_PARK, farOffscreen } from './use-parked-frames'

type FrameWindow = Map<string, 'live' | 'preview' | 'label'>
const EMPTY: FrameWindow = new Map()

// A fitted page can put every document on screen at once. Limit both the number
// of runtimes and the number of large backing surfaces when that happens.
const MAX_LIVE = 8
const MAX_LARGE = 2
const MAX_PREVIEWS = 6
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

function frameWindow(
  frames: readonly Frame[],
  viewport: Viewport,
  size: { width: number; height: number },
  mobile: boolean,
  selected: string | null,
  thread: string | undefined,
  recovering: boolean,
): FrameWindow {
  const result: FrameWindow = new Map()
  if (!size.width || !size.height) return result
  const visible = new Map<string, Frame>()
  let large = 0
  let images = 0
  let previews = 0
  let live = 0
  for (const f of frames) {
    if (f.hidden) continue
    // Keep an edit and an open comment alive across a pan. Select All must
    // not opt the whole canvas back into live documents.
    if (f.id === selected || f.id === thread) {
      result.set(f.id, 'live')
      live++
      if (f.width * f.height >= 500_000) large++
      if (mobile) images += imageCount(f)
    } else if (!farOffscreen(f, viewport, size, 0, mobile ? 0 : 0.5)) {
      if (mobile) visible.set(f.id, f)
      else result.set(f.id, 'live')
    }
  }
  if (!mobile) return result
  for (const id of viewportOrder([...visible.values()], viewport, size.width, size.height)) {
    const f = visible.get(id)!
    const area = f.width * f.height
    const big = area >= 500_000
    const count = imageCount(f)
    // A tall website import can exhaust a phone by itself. Open it as a
    // preview until explicitly selected, including on a fresh socket join.
    if (
      recovering ||
      live >= MAX_LIVE ||
      images + count > MAX_IMAGES ||
      area > 4_000_000 ||
      (big && large >= MAX_LARGE)
    ) {
      result.set(id, previews++ < MAX_PREVIEWS ? 'preview' : 'label')
    } else {
      result.set(id, 'live')
      live++
      if (big) large++
      images += count
    }
  }
  return result
}

/** Start empty until the stage is measured. In particular, never mount the
 * entire page for one commit before the camera restores the saved view. */
export function useFrameWindow(stage: RefObject<HTMLElement | null>, frames: readonly Frame[], mobile: boolean) {
  const enabled = mobile || !CAN_PARK
  const recovering = useRecovery(mobile)
  const selected = useStore((s) => (enabled ? s.selectedId : null))
  const thread = useStore((s) =>
    enabled && s.openCommentThreadId ? s.comments.find((c) => c.id === s.openCommentThreadId)?.frameId : undefined,
  )
  const [shown, setShown] = useState(EMPTY)
  const refresh = useEffectEvent((width: number, height: number) => {
    const next = frameWindow(
      frames,
      useCamera.getState().viewport,
      { width, height },
      mobile,
      selected,
      thread,
      recovering,
    )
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
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        refresh(width, height)
      })
    })
    return () => {
      off()
      cancelAnimationFrame(raf)
      resize.disconnect()
    }
  }, [enabled, stage])
  useLayoutEffect(() => {
    const el = stage.current
    // oxlint-disable-next-line react/set-state-in-effect -- a room update can move a frame under a stationary camera
    if (enabled && el) refresh(el.clientWidth, el.clientHeight)
  }, [enabled, stage, frames, mobile, selected, thread, recovering])
  return enabled ? shown : null
}
