import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { Pressable } from './ui/pressable'

type Scale = 0 | 1 | 2
type Point = { x: number; y: number }
const center = { x: 0.5, y: 0.5 }

export type Inspection = {
  zoom: Scale
  point: Point
  scale: (next: Scale, at?: Point) => void
  pan: (point: Point) => void
}

/** Live comparisons use fractions of each design. History measures the
 *  shared point in artwork pixels from the top left of each revision. */
export function useInspection({ width, height } = { width: 1, height: 1 }) {
  const [zoom, setZoom] = useState<Scale>(0)
  const [target, pan] = useState<Point>()
  const point = target ?? { x: width / 2, y: height / 2 }

  function scale(next: Scale, at = next ? point : undefined) {
    setZoom(next)
    pan(at)
  }

  function inspectKey(key: string, shift: boolean) {
    if (zoom && shift && key.startsWith('arrow')) {
      const dx = key === 'arrowright' ? 0.1 : key === 'arrowleft' ? -0.1 : 0
      const dy = key === 'arrowdown' ? 0.1 : key === 'arrowup' ? -0.1 : 0
      pan({
        x: dx ? clamp(point.x + dx * width, width) : point.x,
        y: dy ? clamp(point.y + dy * height, height) : point.y,
      })
    } else if (key === '=' || key === '+') scale(zoom ? 2 : 1)
    else if (key === '-') scale(zoom === 2 ? 1 : 0)
    else return false
    return true
  }
  return { zoom, point, pan, scale, inspectKey }
}

export function useArtworkSize() {
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setSize(entry.contentRect)
    })
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])

  return { area, size }
}

/** Live comparisons and read-only history share the same inspection gestures.
 *  Each supplies its own sandbox, so a saved document never gets a runtime. */
export function ComparisonArtwork({
  size,
  w,
  h,
  fit,
  zoom,
  point,
  scale,
  pan,
  label,
  children,
}: Inspection & {
  size: { width: number; height: number }
  w: number
  h: number
  fit: number
  label: string
  children: ReactNode
}) {
  const t = useT()
  const ratio = zoom || fit
  const drag = useRef<{ start: Point; origin: Point; moved: boolean } | null>(null)
  // The target is a fraction of the artwork, so the same gesture reaches
  // corresponding details on different-sized designs. Never pan past an edge.
  function move(origin: Point, dx: number, dy: number) {
    pan({
      x: panAxis(origin.x, dx, w, size.width),
      y: panAxis(origin.y, dy, h, size.height),
    })
  }
  return (
    <div
      className="relative overflow-clip bg-white shadow-ring"
      style={{ width: Math.min(size.width, w), height: Math.min(size.height, h) }}
    >
      <div
        className="pointer-events-none absolute origin-top-left"
        style={{
          transform: `translate(${offset(point.x, w, size.width)}px, ${offset(point.y, h, size.height)}px) scale(${ratio})`,
        }}
      >
        {children}
      </div>
      <Pressable
        aria-label={t(zoom ? 'actions.zoomFit' : 'actions.zoomIn') + ' · ' + label}
        className={cn(
          'absolute inset-0 size-full touch-none',
          zoom ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in',
        )}
        onPointerDown={(e) => {
          if (!zoom || e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { origin: point, start: { x: e.clientX, y: e.clientY }, moved: false }
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const { origin, start } = drag.current
          const dx = start.x - e.clientX
          const dy = start.y - e.clientY
          if (Math.hypot(dx, dy) > 3) drag.current.moved = true
          if (drag.current.moved) move(origin, dx, dy)
        }}
        onWheel={(e) => {
          if (zoom) move(point, e.deltaX, e.deltaY)
        }}
        onClick={(e) => {
          if (e.detail && drag.current?.moved) {
            drag.current = null
            return
          }
          if (zoom) return scale(0)
          const rect = e.currentTarget.getBoundingClientRect()
          scale(
            fit < 1 ? 1 : 2,
            e.detail ? { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height } : center,
          )
        }}
      />
    </div>
  )
}

function clamp(value: number, max = 1) {
  return Math.min(max, Math.max(0, value))
}

function offset(at: number, length: number, available: number) {
  return Math.min(0, Math.max(available - length, available / 2 - at * length))
}

function panAxis(at: number, delta: number, length: number, available: number) {
  if (length <= available || !delta) return at
  return clamp((available / 2 - offset(at, length, available) + delta) / length)
}
