// Fixed sizes let different cameras reuse a render. Bound the total decoded
// pixels in a fitted view as well as the size of any single preview.
const EDGES = [16, 32, 64, 128, 256, 512] as const
export type StageEdge = (typeof EDGES)[number]
const PIXELS = 4 * 1024 * 1024

export function stageEdge(screenEdge: number, density: number, visible: number): StageEdge {
  const wanted = screenEdge * Math.min(2, density)
  let edge: StageEdge = EDGES[0]
  for (const size of EDGES) {
    if (size * size * visible > PIXELS) break
    edge = size
    if (edge >= wanted) break
  }
  return edge
}

export function parseStageEdge(value: unknown): StageEdge | undefined {
  return EDGES.find((edge) => String(edge) === value)
}
