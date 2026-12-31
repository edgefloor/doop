import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Frame, Presence, StreamActor } from '../../shared/types'
import { farOffscreen } from '../hooks/use-parked-frames'
import { useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { onFramePaint, renderedDraft } from '../lib/frameDelivery'

// A presence can reserve many frames but still has only one cursor. A missing
// document on a lazily loaded page is never sufficient evidence of a draft.
export function useAgentDrafts() {
  return useStore(
    useShallow(
      (s) =>
        new Set(
          Object.values(s.presences).flatMap((p) => (p.kind === 'agent' && p.draftFrameIds ? p.draftFrameIds : [])),
        ),
    ),
  )
}

const FADE_MS = 220
const MAX_PIXELS = 1_000_000
type Preview = NonNullable<Presence['draftPreview']>
type Draft = {
  ready?: number
  expires?: number
  source?: Preview
  preview?: { source: Preview; image?: HTMLImageElement; ready?: boolean }
}

// One light field across every reservation. The dots are a small repeating
// mask, independent of document resolution and the number of frames.
function dots(ctx: CanvasRenderingContext2D) {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 6
  const dot = tile.getContext('2d')
  if (!dot) return null
  dot.beginPath()
  dot.arc(3, 3, 1, 0, Math.PI * 2)
  dot.fillStyle = '#e0dcffb8'
  dot.fill()
  return ctx.createPattern(tile, 'repeat')
}

function paint(ctx: CanvasRenderingContext2D, mask: CanvasPattern | null, width: number, height: number, time: number) {
  const x = width * (0.5 + 0.45 * Math.sin(time * 0.49))
  const y = height * (0.5 + 0.35 * Math.cos(time * 0.66))
  const r = Math.max(width, height)
  ctx.globalCompositeOperation = 'source-atop'
  const silk = ctx.createLinearGradient(x - r * 0.43, y - r * 0.42, x + r * 0.43, y + r * 0.42)
  silk.addColorStop(0, '#302f3c')
  silk.addColorStop(0.42, '#514774')
  silk.addColorStop(0.73, '#36364b')
  silk.addColorStop(1, '#384a65')
  ctx.fillStyle = silk
  ctx.fillRect(0, 0, width, height)
  if (mask) {
    ctx.fillStyle = mask
    ctx.fillRect(0, 0, width, height)
  }
  // A soft curved band travels across the dots. Keeping the geometry
  // fixed lets adjacent frames pick up the same wave at the same instant.
  const shade = ctx.createRadialGradient(x, y, 0, x, y, r)
  const crest = 0.34 + 0.16 * Math.sin(time * 0.94)
  shade.addColorStop(0, '#413866ab')
  shade.addColorStop(crest - 0.14, '#423f68a0')
  shade.addColorStop(crest, '#8073aa20')
  shade.addColorStop(crest + 0.19, '#36354cc4')
  shade.addColorStop(1, '#302f3cbf')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
}

export function AgentDrafts({
  stage,
  frames,
  ids,
}: {
  stage: RefObject<HTMLElement | null>
  frames: readonly Frame[]
  ids: ReadonlySet<string>
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<ReturnType<typeof draftLayer>>(undefined)
  const streams = useStore((s) => s.streams)
  const previews = useStore(
    useShallow((s) =>
      Object.values(s.presences).flatMap((p) =>
        p.kind === 'agent' && p.draftPreview && p.draftFrameIds?.includes(p.draftPreview.frameId)
          ? [p.draftPreview]
          : [],
      ),
    ),
  )
  useLayoutEffect(() => {
    const el = canvas.current
    const host = stage.current
    if (!el || !host || (!ids.size && !layer.current)) return
    if (!layer.current) {
      const ctx = el.getContext('2d')
      if (!ctx) return
      layer.current = draftLayer(ctx, host, () => {
        layer.current = undefined
      })
    }
    layer.current.update(frames, ids, streams, previews)
  }, [stage, ids, frames, streams, previews])
  useLayoutEffect(() => () => layer.current?.dispose(), [])
  return (
    <canvas
      aria-hidden="true"
      data-agent-drafts=""
      className="pointer-events-none absolute top-0 left-0 origin-top-left"
      style={{ zIndex: frames.length + 1 }}
      width={0}
      height={0}
      ref={canvas}
    />
  )
}

function draftLayer(ctx: CanvasRenderingContext2D, host: HTMLElement, done: () => void) {
  const el = ctx.canvas
  const active = new Map<string, Draft>()
  let frames: readonly Frame[] = []
  let visible: { id: string; cx: number; cy: number; fw: number; fh: number; angle: number }[] = []

  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const mask = dots(ctx)
  let w = 0,
    h = 0,
    raf = 0,
    last = 0,
    timer = 0
  const resize = () => {
    if (!active.size || (w === host.clientWidth && h === host.clientHeight)) return
    w = host.clientWidth
    h = host.clientHeight
    el.style.width = w + 'px'
    el.style.height = h + 'px'
    project()
  }
  function draw() {
    cancelAnimationFrame(raf)
    if (!w || !h || document.hidden || !active.size) return
    const time = performance.now()
    const reduced = motion.matches
    let fading = false
    let expires = Infinity
    for (const [id, d] of active) {
      if ((d.expires ?? Infinity) <= time || (d.ready !== undefined && (reduced || time >= d.ready + FADE_MS))) {
        active.delete(id)
      } else if (d.ready !== undefined) fading = true
      else expires = Math.min(expires, d.expires ?? Infinity)
    }
    if (!active.size) {
      dispose()
      return
    }
    clearTimeout(timer)
    if (Number.isFinite(expires)) timer = window.setTimeout(draw, expires - time + 1)
    if (!visible.length) return
    ctx.resetTransform()
    ctx.clearRect(0, 0, el.width, el.height)
    ctx.setTransform(el.width / w, 0, 0, el.height / h, 0, 0)
    let painted = false
    let animated = false
    for (const { id, cx, cy, fw, fh, angle } of visible) {
      const d = active.get(id)
      if (!d && !painted) continue
      ctx.save()
      ctx.translate(cx, cy)
      if (angle) ctx.rotate(angle)
      ctx.clearRect(-fw / 2, -fh / 2, fw, fh)
      if (d) {
        if (d.ready !== undefined) ctx.globalAlpha = Math.max(0, 1 - (time - d.ready) / FADE_MS)
        ctx.fillStyle = '#fff'
        ctx.fillRect(-fw / 2, -fh / 2, fw, fh)
        painted = true
        if (!d.preview?.image) animated = true
      }
      ctx.restore()
    }
    if (!painted && !fading) return
    if (animated) paint(ctx, mask, w, h, reduced ? 1 : time / 1000)
    // A data-URL SVG decoded as an image cannot run scripts, navigate or
    // fetch external assets. Source-atop keeps the same occlusion and fade
    // as the reservation, with no additional live documents.
    for (const { id, cx, cy, fw, fh, angle } of visible) {
      const displayed = active.get(id)?.preview
      if (!displayed?.image) continue
      ctx.save()
      ctx.globalCompositeOperation = 'source-atop'
      ctx.translate(cx, cy)
      if (angle) ctx.rotate(angle)
      ctx.fillStyle = '#fff'
      ctx.fillRect(-fw / 2, -fh / 2, fw, fh)
      ctx.drawImage(displayed.image, -fw / 2, -fh / 2, fw, fh)
      ctx.restore()
      if (displayed.ready)
        renderedDraft(
          displayed.source,
          el,
          () => active.get(id)?.preview === displayed && visible.some((v) => v.id === id),
        )
    }
    last = time
    if (!reduced && (animated || fading)) raf = requestAnimationFrame(tick)
  }
  function tick(time: number) {
    if (time - last < 40) raf = requestAnimationFrame(tick)
    else draw()
  }
  // Camera movement and frame changes update the mask geometry. Animation
  // ticks never read layout or walk offscreen artboards.
  function project() {
    if (!w || !h || !active.size) return
    const vp = useCamera.getState().viewport
    const { x, y, zoom } = vp
    el.style.transform = `translate(${-x / zoom}px,${-y / zoom}px) scale(${1 / zoom})`
    visible = []
    let found = false
    for (const f of frames) {
      const draft = active.has(f.id)
      if (f.hidden || (!found && !draft) || farOffscreen(f, vp, { width: w, height: h }, 0, 0)) continue
      found ||= draft
      const layer = active.get(f.id)
      if (layer && !layer.expires) preview(f.id, layer, layer.source)
      const fw = f.width * zoom,
        fh = f.height * zoom
      visible.push({
        id: f.id,
        cx: x + f.x * zoom + fw / 2,
        cy: y + f.y * zoom + fh / 2,
        fw,
        fh,
        angle: ((f.rotation ?? 0) * Math.PI) / 180,
      })
    }
    const scale = Math.min(1.5, window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)))
    const width = found ? Math.floor(w * scale) : 0
    const height = found ? Math.floor(h * scale) : 0
    if (el.width !== width) el.width = width
    if (el.height !== height) el.height = height
    draw()
  }
  const unwatch = onFramePaint(({ id, updatedAt, rendered }) => {
    const draft = active.get(id)
    const frame = draft && frames.find((f) => f.id === id)
    if (
      !draft?.expires ||
      draft.ready !== undefined ||
      !frame ||
      updatedAt !== frame.updatedAt ||
      (rendered ?? 0) !== (frame.rendered ?? 0)
    )
      return
    draft.ready = performance.now()
    draw()
  })
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  const stop = useCamera.subscribe(project)
  motion.addEventListener('change', draw)
  document.addEventListener('visibilitychange', draw)

  function dispose() {
    active.clear()
    cancelAnimationFrame(raf)
    clearTimeout(timer)
    unwatch()
    observer.disconnect()
    stop()
    motion.removeEventListener('change', draw)
    document.removeEventListener('visibilitychange', draw)
    el.width = el.height = 0
    el.style.width = el.style.height = '0px'
    done()
  }
  function preview(id: string, draft: Draft, source?: Preview) {
    const old = draft.preview
    if (!source) {
      delete draft.preview
      return
    }
    if (old?.source === source) return
    if (old?.ready && old.source.svg === source.svg) {
      draft.preview = { ...old, source }
      return
    }
    const current: NonNullable<Draft['preview']> = (draft.preview = { source, image: old?.image, ready: false })
    const image = new Image()
    image.onload = () => {
      if (active.get(id)?.preview !== current) return
      current.image = image
      current.ready = true
      draw()
    }
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source.svg)
  }

  function update(
    next: readonly Frame[],
    ids: ReadonlySet<string>,
    streams: Record<string, StreamActor>,
    previews: Preview[],
  ) {
    frames = next
    const pending = useStore.getState().pendingFrames
    const keep = new Set<string>()
    for (const f of frames) {
      if (f.hidden) continue
      if (ids.has(f.id) && !f.html) {
        if (!active.has(f.id)) active.set(f.id, {})
        const draft = active.get(f.id)!
        draft.expires = draft.ready = undefined
        draft.source = previews.find((p) => p.frameId === f.id)
        if (!draft.source) delete draft.preview
      }
      const draft = active.get(f.id)
      if (!draft || (!ids.has(f.id) && !f.html && !pending[f.id])) continue
      // StagePreview waits for the stream to settle before it can request
      // a tile. A live document can still acknowledge during the stream.
      if (f.html || !ids.has(f.id)) {
        if (streams[f.id]) draft.expires = Infinity
        else if (!Number.isFinite(draft.expires)) draft.expires = performance.now() + 11000
      }
      keep.add(f.id)
    }
    for (const id of active.keys()) if (!keep.has(id)) active.delete(id)
    if (!active.size) dispose()
    else if (!w || !h) resize()
    else project()
  }
  return { update, dispose }
}
