import { useEffect, useRef } from 'react'

const outline =
  'M3.55 60.94C3.55 27.1 28.02 3.55 60.94 3.55C94.8 3.55 116.45 28.01 116.45 60C116.45 93.87 92.93 116.45 60 116.45C25.19 116.45 3.55 93.87 3.55 60.94Z'
const middle = 'M17.7 60C17 32 32 16 60 18.5C87 20 106 39 102 63C98 85 77 104 56 104C32 104 18.4 83 17.7 60Z'
const counter =
  'M37.5 37.5C25.8 42.9 26.8 54.6 33.25 68.56C41.81 85.68 50.37 93.17 60 93.17C69.63 93.17 79.26 81.4 85.68 64.28C91.03 49.3 86.75 39.67 74.98 36.46C65.35 33.25 47.16 34.32 37.5 37.5Z'

const contours = [outline, middle, counter]

const tau = Math.PI * 2
const identity: Basis = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
const silk = [
  [0, '#4924c4'],
  [0.1, '#7444ff'],
  [0.18, '#ae7aff'],
  [0.235, '#efcbff'],
  [0.32, '#9956ff'],
  [0.46, '#5027db'],
  [0.56, '#37139a'],
  [0.68, '#7151fb'],
  [0.76, '#7acfff'],
  [0.82, '#a393ff'],
  [0.91, '#7954fd'],
  [1, '#4924c4'],
] as const

// Right-handed basis: z comes toward the viewer. Each hinge inherits its parent.
type Vec = [number, number, number]
type Basis = [Vec, Vec, Vec]
function mix(a: Vec, b: Vec, c: number, s: number): Vec {
  return [a[0] * c + b[0] * s, a[1] * c + b[1] * s, a[2] * c + b[2] * s]
}
function hinge([u, v, n]: Basis, theta: number): Basis {
  const c = Math.cos(theta),
    s = Math.sin(theta)
  return [u, mix(v, n, c, s), mix(n, v, c, -s)]
}
function rotate([u, v, n]: Basis, theta: number): Basis {
  const c = Math.cos(theta),
    s = Math.sin(theta)
  return [mix(u, v, c, s), mix(v, u, c, -s), n]
}

// The three profiles share a center and each sits inside the clear radius
// of its parent. The second harmonic shapes the center like Tondo's O.
const angles = Array.from({ length: 112 }, (_, i) => (i * tau) / 112)
const radii = [56.2, 41, 25.4]
const profiles = radii.map((r, i) => {
  const shape = [0.45, 1.08, 2.85][i]!
  return angles.map(
    (a) => [r * Math.cos(a) - shape * Math.sin(2 * a), r * Math.sin(a) - shape * Math.cos(2 * a)] as const,
  )
})

function ring(ctx: CanvasRenderingContext2D, basis: Basis, index: number, lightAngle: number, child?: () => void) {
  const [u, v, n] = basis
  const side = Math.hypot(n[0], n[1])
  const orientation = Math.atan2(n[0], -n[1]) + (n[2] < 0 ? Math.PI : 0)
  const c = Math.cos(orientation),
    s = Math.sin(orientation)
  const radius = radii[index]!
  const depth = 3.25 * side
  const points = profiles[index]!.map(([x, y]) => {
    const sx = x * u[0] + y * v[0],
      sy = x * u[1] + y * v[1]
    return { x: c * sx + s * sy, y: c * sy - s * sx }
  })
  let left = 0,
    right = 0
  points.forEach((p, i) => {
    if (p.x < points[left]!.x) left = i
    if (p.x > points[right]!.x) right = i
  })
  // Project the cap and both exposed walls separately. Looking along the
  // edge, the nearer wall covers the back of the bore.
  const front = new Path2D()
  const inside = new Path2D(),
    outside = new Path2D()
  for (const sign of [-1, 1]) {
    const walls = sign > 0 ? outside : inside
    const k = 1 + (sign * 4.4) / radius
    const start = sign === 1 ? right : left
    const end = sign === 1 ? left : right
    const dir = n[2] >= 0 ? 1 : -1
    const count = (points.length + dir * (end - start)) % points.length
    for (let i = 0; i < points.length; i++) {
      const p = points[(points.length + start + i * dir) % points.length]!
      if (i === 0) front.moveTo(k * p.x, k * p.y - depth)
      else front.lineTo(k * p.x, k * p.y - depth)
      if (i === 0) walls.moveTo(k * p.x, k * p.y - depth)
      else if (i <= count) walls.lineTo(k * p.x, k * p.y - depth)
    }
    for (let i = count; i >= 0; i--) {
      const p = points[(points.length + start + i * dir) % points.length]!
      walls.lineTo(k * p.x, k * p.y + depth)
    }
    walls.closePath()
    front.closePath()
  }
  // Keep the lights fixed in view space when a ring turns over.
  const light = ctx.createConicGradient(lightAngle - orientation, 0, 0)
  for (const [pos, color] of silk) light.addColorStop(pos, color)
  const edge = ctx.createLinearGradient(-radius, 0, radius, 0)
  edge.addColorStop(0, '#210951')
  edge.addColorStop(0.28, '#4e2eb7')
  edge.addColorStop(0.5, '#8975fc')
  edge.addColorStop(0.72, '#4e2eb7')
  edge.addColorStop(1, '#210951')
  const x = radius * (c + s * 0.38)
  const y = radius * (c * 0.38 - s)
  const finish = ctx.createLinearGradient(-x, -y, x, y)
  finish.addColorStop(0, '#2f04a255')
  finish.addColorStop(0.24, '#29076900')
  finish.addColorStop(0.63, '#e7dfff44')
  finish.addColorStop(1, '#2b026766')
  function paint(occlusionRadius = 0) {
    ctx.save()
    ctx.rotate(orientation)
    if (occlusionRadius) {
      ctx.beginPath()
      ctx.arc(0, 0, occlusionRadius, 0, Math.PI)
      ctx.clip()
    }
    ctx.fillStyle = '#2e157e'
    ctx.fill(inside)
    ctx.fillStyle = edge
    ctx.fill(outside)
    ctx.fillStyle = light
    ctx.fill(front, 'evenodd')
    ctx.fillStyle = finish
    ctx.fill(front, 'evenodd')
    ctx.clip(front, 'evenodd')
    ctx.lineWidth = 1.35
    ctx.strokeStyle = '#eee6ff80'
    ctx.stroke(front)
    ctx.restore()
  }
  paint()
  if (child) {
    child()
    // The projected axis divides the rim into a far and a near half.
    // Redraw the near lip over the smaller ring as it passes behind.
    const reach = radii[index + 1]! + 8
    if ((radius - 6) * Math.abs(n[2]) - depth < reach) paint(reach)
  }
}

function painter(ctx: CanvasRenderingContext2D, density: number) {
  const size = ctx.canvas.width
  // Filter the bevels down to the actual pixel grid before compositing.
  const buffer = document.createElement('canvas')
  buffer.width = buffer.height = size * (density >= 1.5 ? 2 : 4)
  const surface = buffer.getContext('2d')
  if (!surface) return
  const scale = buffer.width / 132
  surface.setTransform(scale, 0, 0, scale, 66 * scale, 66 * scale)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return (time: number) => {
    const t = (time * tau) / 18
    const roll = -0.94 + 0.28 * Math.sin(2 * t) + 0.1 * Math.sin(5 * t)
    const outer = hinge(rotate(identity, roll), 0.34 * Math.sin(2 * t + 0.15) + 0.14 * Math.sin(5 * t))
    const middle = hinge(outer, 2 * t - 0.32 * Math.sin(4 * t))
    const pivot = rotate(middle, 1.22)
    const core = rotate(hinge(pivot, -3 * t + 0.32 * Math.sin(6 * t) + 0.06), -0.33)
    const light = -0.45 + 0.32 * Math.sin(3 * t)
    surface.clearRect(-66, -66, 132, 132)
    ring(surface, outer, 0, light, () => {
      ring(surface, middle, 1, light - 0.91 + 0.36 * Math.sin(2 * t), () => {
        ring(surface, core, 2, light - 1.82 + 0.45 * Math.sin(3 * t))
      })
    })
    ctx.clearRect(0, 0, size, size)
    ctx.drawImage(buffer, 0, 0, size, size)
  }
}

function OrbitArtwork({ active, size }: { active: boolean; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let elapsed = 0
    let last = 0
    let draw: ReturnType<typeof painter>
    let display: MediaQueryList
    const tick = (now: number) => {
      // Use the display clock. Skip lost time after a long main-thread stall.
      elapsed += Math.min(Math.max(0, now - last), 50)
      last = now
      draw?.(elapsed / 1000)
      frame = requestAnimationFrame(tick)
    }
    const play = () => {
      cancelAnimationFrame(frame)
      if (!active || !draw || reduced.matches || document.hidden) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
    const resize = () => {
      const density = window.devicePixelRatio || 1
      display = window.matchMedia(`(resolution: ${density}dppx)`)
      display.addEventListener('change', resize, { once: true })
      canvas.width = canvas.height = Math.round(size * density)
      draw = painter(ctx, density)
      draw?.(elapsed / 1000)
      play()
    }
    resize()
    if (active) {
      reduced.addEventListener('change', play)
      document.addEventListener('visibilitychange', play)
    }
    return () => {
      display.removeEventListener('change', resize)
      document.removeEventListener('visibilitychange', play)
      reduced.removeEventListener('change', play)
      cancelAnimationFrame(frame)
    }
  }, [active, size])
  return (
    <canvas
      aria-hidden
      ref={ref}
      className="inline-block shrink-0 align-[-2px]"
      style={{ width: size, height: size }}
    />
  )
}

export function OrbitMark({ active = false, size = 22, color }: { active?: boolean; size?: number; color?: string }) {
  // At cursor and avatar size the highlights would close the negative space.
  if (size >= 20 && !color) return <OrbitArtwork active={active} size={size} />
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      className="inline-block shrink-0 align-[-2px]"
      style={{ color }}
      viewBox="-2 -2 124 124"
      fill="none"
      stroke="currentColor"
      strokeWidth="7.1"
    >
      {contours.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  )
}
