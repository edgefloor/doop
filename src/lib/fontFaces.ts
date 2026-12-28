import { splitCss } from './fillOpacity'

/** CSSOM reports family names both quoted and bare. Keep a comma inside quotes. */
export function fontName(stack: string) {
  const first = splitCss(stack)[0]!
  return first.replace(/^["']|["']$/g, '').replace(/\\(["'\\])/g, '$1')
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

/** A suggestion, never a rewrite. Prefer the selected style, then the
 *  smallest weight change, keeping off-step variable weights intact. */
export function nearestFace(faces: readonly Face[], style: string, weight: string): Face | undefined {
  const current = Number(weight)
  let best: Face | undefined
  let distance = Infinity
  for (const face of faces) {
    const { min, max } = weightRange(face.weight)
    const w = Math.max(min, Math.min(current, max))
    const delta = Math.abs(w - current) + (face.style === style ? 0 : 1000)
    if (delta < distance) {
      best = { weight: String(w), style: face.style }
      distance = delta
    }
  }
  return best
}
