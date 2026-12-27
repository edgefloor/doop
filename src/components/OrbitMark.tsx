import { useEffect, useRef } from 'react'

/** The course's Orbit animation, rendered at toolbar size. */
function drawOrbit(ctx: CanvasRenderingContext2D, time: number) {
  ctx.clearRect(0, 0, 400, 400)
  const turn = 2 * Math.PI
  const rotation = -0.67 + 0.12 * Math.sin(time)
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  ctx.globalCompositeOperation = 'lighter'
  for (let strand = 0; strand < 80; strand++) {
    const q = (strand * turn) / 80
    ctx.beginPath()
    for (let point = 0; point <= 140; point++) {
      const a = (point * turn) / 140
      const twist = 2 * a + q + time * 1.6
      const radius = 111 + 34 * Math.cos(twist) + 8 * Math.sin(3 * a + time)
      const z = 42 * Math.sin(twist) + 41 * Math.cos(2 * a + 0.5 * time)
      const x = radius * Math.cos(a)
      const y = radius * Math.sin(a) * 0.78 - z * 0.63
      ctx.lineTo(200 + x * cos - y * sin, 200 + x * sin + y * cos)
    }
    ctx.lineWidth = 2.1
    ctx.strokeStyle = `hsla(${257 + 34 * Math.sin(q + time)},98%,72%,${0.35 + 0.18 * Math.cos(3 * q - time)})`
    ctx.stroke()
  }
}

export function OrbitMark({ active }: { active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const scale = canvas.width / 400
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let last = 0
    const tick = (now: number) => {
      if (now - last >= 80) {
        drawOrbit(ctx, 5.98 + now * 0.00053)
        last = now
      }
      frame = requestAnimationFrame(tick)
    }
    const start = () => {
      cancelAnimationFrame(frame)
      drawOrbit(ctx, 5.98)
      if (active && !reduced.matches) frame = requestAnimationFrame(tick)
    }
    start()
    reduced.addEventListener('change', start)
    return () => {
      reduced.removeEventListener('change', start)
      cancelAnimationFrame(frame)
    }
  }, [active])
  return <canvas aria-hidden ref={ref} width={128} height={128} className="size-[30px] shrink-0" />
}
