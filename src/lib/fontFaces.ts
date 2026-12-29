import { splitCss } from './fillOpacity'

/** CSSOM reports family names both quoted and bare. Keep a comma inside quotes. */
export function fontName(stack: string) {
  const first = splitCss(stack)[0]!
  return first.replace(/^["']|["']$/g, '').replace(/\\(["'\\])/g, '$1')
}

/** The menu selects the primary family. Different language-specific
 * fallbacks need not leave the menu on Mixed after a successful edit. */
export function samePrimaryFamily(a: string, b: string) {
  return a === b || fontName(a).toLowerCase() === fontName(b).toLowerCase()
}

/** When changing the primary family, keep the author's named fallbacks.
 *  A lone generic instead follows the category of the new family. */
export function withFallbacks(choice: string, stack: string) {
  const name = fontName(choice).toLowerCase()
  const fallbacks = splitCss(stack)
    .slice(1)
    .filter((value) => fontName(value).toLowerCase() !== name)
  const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+)$/i
  if (!fallbacks.length || (fallbacks.length === 1 && generic.test(fallbacks[0]!))) return choice
  return [splitCss(choice)[0], ...fallbacks].join(', ')
}

export type Face = { weight: string; style: string }

export function weightRange(value: string) {
  const [min = 400, max = min] = value
    .split(' ')
    .map((word) => (word === 'normal' ? 400 : word === 'bold' ? 700 : Number(word)))
  return { min, max }
}

// CSS searches in one direction first. For requests between 400 and 500,
// it looks up to 500, then below the request, then above 500.
function weightGroup(request: number, candidate: number) {
  if (request < 400) return candidate <= request ? 0 : 1
  if (request > 500) return candidate >= request ? 0 : 1
  if (candidate > 500) return 2
  return candidate >= request ? 0 : 1
}

/** Use the same fallback for the load warning and the optional correction.
 * A numerically closer weight may belong to a different file entirely. */
export function nearestFace(faces: readonly Face[], style: string, weight: string): Face | undefined {
  const match = [style, 'oblique', 'italic', 'normal'].find((s) => faces.some((face) => face.style === s))
  if (!match) return
  const current = Number(weight)
  let best: number | undefined
  let group = Infinity
  for (const face of faces) {
    if (face.style !== match) continue
    const { min, max } = weightRange(face.weight)
    const w = Math.max(min, Math.min(current, max))
    const rank = weightGroup(current, w)
    if (best === undefined || rank < group || (rank === group && Math.abs(w - current) < Math.abs(best - current))) {
      best = w
      group = rank
    }
  }
  if (best !== undefined) return { weight: String(best), style: match }
}
