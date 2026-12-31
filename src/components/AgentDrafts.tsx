import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Frame, Presence, StreamActor, UpcomingFrame } from '../../shared/types'
import { farOffscreen } from '../hooks/use-parked-frames'
import { useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { onAgentFrameCreated, onFramePaint } from '../lib/frameDelivery'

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
type Draft = { label: string; ready?: number; expires?: number }
type Box = Pick<Frame, 'id' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'hidden'>

function loadingFrames(presences: Record<string, Presence>, pageId: string | null) {
  const labels = new Map<string, string | UpcomingFrame>()
  for (const p of Object.values(presences)) {
    if (p.kind !== 'agent') continue
    const loading = p.loadingFrame
    const target = loading?.frameId ?? p.draftFrameIds?.[0]
    for (const id of p.draftFrameIds ?? []) {
      labels.set(id, id === target ? (loading?.label ?? 'Designing…') : 'Queued')
    }
    p.upcomingFrames?.forEach((box, i) => {
      if (box.pageId === pageId) labels.set('upcoming:' + p.clientId + ':' + i, box)
    })
  }
  return labels
}

// Work in screen pixels so the message remains legible at overview zoom.
function caption(ctx: CanvasRenderingContext2D, label: string, width: number, height: number) {
  if (width < 44 || height < 18) return
  const size = Math.min(15, Math.max(10, width / 10), height / 1.8)
  ctx.font = '600 ' + size + 'px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = label === 'Queued' ? '#e2dff4' : '#fff'
  const limit = width - 12
  const lines: string[] = []
  for (const word of label.split(' ')) {
    const last = lines.at(-1)
    if (last && ctx.measureText(last + ' ' + word).width <= limit) lines[lines.length - 1] = last + ' ' + word
    else lines.push(word)
  }
  const step = size * 1.35
  if (lines.length > 3 || lines.length * step > height || lines.some((line) => ctx.measureText(line).width > limit)) {
    const verb = label.split(' ')[0]!.replace(/…$/, '') + '…'
    const short = [verb, 'Loading…', '…'].find((text) => ctx.measureText(text).width <= limit)
    if (short) ctx.fillText(short, 0, 0)
    return
  }
  lines.forEach((line, i) => ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * step))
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
  dot.fillStyle = '#e0dcff50'
  dot.fill()
  return ctx.createPattern(tile, 'repeat')
}

function field(ctx: CanvasRenderingContext2D, width: number, height: number, time: number) {
  const x = width * (0.5 + 0.45 * Math.sin(time * 0.49))
  const y = height * (0.5 + 0.35 * Math.cos(time * 0.66))
  const r = Math.max(width, height)
  const silk = ctx.createLinearGradient(x - r * 0.43, y - r * 0.42, x + r * 0.43, y + r * 0.42)
  silk.addColorStop(0, '#302f3c')
  silk.addColorStop(0.42, '#514774')
  silk.addColorStop(0.73, '#36364b')
  silk.addColorStop(1, '#384a65')
  // A soft curved band travels across the dots. Keeping the geometry
  // fixed lets adjacent frames pick up the same wave at the same instant.
  const shade = ctx.createRadialGradient(x, y, 0, x, y, r)
  const crest = 0.34 + 0.16 * Math.sin(time * 0.94)
  shade.addColorStop(0, '#413866ab')
  shade.addColorStop(crest - 0.14, '#423f68a0')
  shade.addColorStop(crest, '#8073aa20')
  shade.addColorStop(crest + 0.19, '#36354cc4')
  shade.addColorStop(1, '#302f3cbf')
  return { silk, shade }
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
  const arriving = useRef(new Set<string>())
  useLayoutEffect(() => onAgentFrameCreated(({ id }) => arriving.current.add(id)), [])
  const streams = useStore((s) => s.streams)
  const labels = useStore(useShallow((s) => loadingFrames(s.presences, s.activePageId)))
  useLayoutEffect(() => {
    const el = canvas.current
    const host = stage.current
    if (!el || !host || (!labels.size && !arriving.current.size && !layer.current)) return
    if (!layer.current) {
      const ctx = el.getContext('2d')
      if (!ctx) return
      layer.current = draftLayer(ctx, host, () => {
        layer.current = undefined
      })
    }
    layer.current.update(frames, ids, streams, labels, arriving.current)
    arriving.current.clear()
  }, [stage, ids, frames, streams, labels])
  useLayoutEffect(() => () => layer.current?.dispose(), [])
  return (
    <canvas
      role="status"
      aria-label={
        [...new Set([...labels.values()].map((l) => (typeof l === 'string' ? l : l.label)))].join(', ') || undefined
      }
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
  let upcoming: Box[] = []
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
    const { silk, shade } = field(ctx, w, h, reduced ? 1 : time / 1000)
    let painted = false
    let animating = fading
    for (const { id, cx, cy, fw, fh, angle } of visible) {
      const d = active.get(id)
      if (!d && !painted) continue
      ctx.save()
      ctx.translate(cx, cy)
      if (angle) ctx.rotate(angle)
      ctx.clearRect(-fw / 2, -fh / 2, fw, fh)
      ctx.beginPath()
      ctx.rect(-fw / 2, -fh / 2, fw, fh)
      ctx.restore()
      if (!d) continue
      // Fill in stage coordinates so the wave is shared across screens.
      ctx.save()
      if (d.ready !== undefined) ctx.globalAlpha = Math.max(0, 1 - (time - d.ready) / FADE_MS)
      const queued = d.label === 'Queued'
      ctx.fillStyle = queued ? '#373648' : silk
      ctx.fill()
      ctx.strokeStyle = '#c9bcff66'
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.globalCompositeOperation = 'source-atop'
      if (!queued) {
        animating = true
        ctx.fillStyle = shade
        ctx.fill()
      }
      // Anchor both the dot pattern and the text to the screen itself.
      ctx.translate(cx, cy)
      if (angle) ctx.rotate(angle)
      if (mask) {
        ctx.fillStyle = mask
        ctx.fill()
      }
      caption(ctx, d.label, fw, fh)
      ctx.restore()
      painted = true
    }
    if (!animating || reduced) return
    last = time
    raf = requestAnimationFrame(tick)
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
    for (const f of upcoming.length ? [...upcoming, ...frames] : frames) {
      const draft = active.has(f.id)
      if (f.hidden || (!found && !draft) || farOffscreen(f, vp, { width: w, height: h }, 0, 0)) continue
      found ||= draft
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
  function update(
    next: readonly Frame[],
    ids: ReadonlySet<string>,
    streams: Record<string, StreamActor>,
    labels: ReadonlyMap<string, string | UpcomingFrame>,
    created: ReadonlySet<string>,
  ) {
    frames = next
    const pending = useStore.getState().pendingFrames
    const keep = new Set<string>()
    // Provisional boxes are below saved frames, never in the document or hit testing.
    upcoming = []
    for (const [id, hint] of labels) {
      if (typeof hint === 'string') continue
      upcoming.push({ id, ...hint })
      active.set(id, { label: hint.label })
      keep.add(id)
    }
    for (const f of frames) {
      if (f.hidden) continue
      const label = labels.get(f.id)
      if (created.has(f.id) && (f.html || pending[f.id])) active.set(f.id, { label: 'Loading…' })
      if (ids.has(f.id) && !f.html && typeof label === 'string') active.set(f.id, { label })
      const draft = active.get(f.id)
      if (!draft || (!ids.has(f.id) && !f.html && !pending[f.id])) continue
      // StagePreview waits for the stream to settle before it can request
      // a tile. A live document can still acknowledge during the stream.
      if (f.html || !ids.has(f.id)) {
        draft.label = 'Loading…'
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
