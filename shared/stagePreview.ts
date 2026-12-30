// Fixed sizes let different cameras reuse a render. Tall pages can use a
// longer edge than square designs without costing more decoded pixels.
const EDGES = [16, 32, 64, 128, 256, 384, 512, 768, 1024, 1280, 1536, 2048, 2560, 3072, 4096] as const
export type StageEdge = (typeof EDGES)[number]
export const STAGE_PIXELS = 4 * 1024 * 1024
const MAX_DENSITY = 3

interface Size {
  width: number
  height: number
}

function pixels(edge: StageEdge, ratio: number) {
  return edge * Math.ceil(edge * ratio)
}

// Also enforce the single-image bound for direct requests to /i/.
export function stageScale({ width, height }: Size, edge: StageEdge) {
  const long = Math.max(1, width, height)
  const ratio = Math.min(width, height) / long
  let allowed = edge
  while (pixels(allowed, ratio) > STAGE_PIXELS) allowed = EDGES[EDGES.indexOf(allowed) - 1]!
  return Math.min(MAX_DENSITY, allowed / long)
}

/** Only preview surfaces share this budget. Allocate by projected area,
 * then spend rounding headroom in viewport order (centre first). */
export function stageEdges(frames: readonly Size[], density: number): StageEdge[] {
  const scale = Math.min(MAX_DENSITY, density)
  let demand = 0
  let available = STAGE_PIXELS
  const sizes = frames.map(({ width, height }) => {
    const long = Math.max(1, width, height)
    const ratio = Math.min(width, height) / long
    const wanted = Math.min(long * scale, EDGES[EDGES.length - 1]!)
    const minimum = pixels(EDGES[0], ratio)
    available -= minimum
    const area = Math.max(0, wanted * wanted * ratio - minimum)
    demand += area
    return { ratio, wanted, area, minimum }
  })
  let remaining = STAGE_PIXELS
  const edges = sizes.map(({ ratio, wanted, area, minimum }) => {
    const share = minimum + (area / Math.max(1, demand)) * available
    let edge: StageEdge = EDGES[0]
    for (const size of EDGES) {
      if (pixels(size, ratio) > share) break
      edge = size
      if (size >= wanted) break
    }
    remaining -= pixels(edge, ratio)
    return edge
  })
  for (const [i, { ratio, wanted }] of sizes.entries()) {
    const edge = edges[i]!
    if (edge >= wanted) continue
    const next = EDGES[EDGES.indexOf(edge) + 1]
    if (!next) continue
    const extra = pixels(next, ratio) - pixels(edge, ratio)
    if (extra <= remaining) {
      edges[i] = next
      remaining -= extra
    }
  }
  return edges
}

export function parseStageEdge(value: unknown): StageEdge | undefined {
  return EDGES.find((edge) => String(edge) === value)
}
