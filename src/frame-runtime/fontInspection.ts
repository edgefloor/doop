import { fontName, nearestFace, weightRange, type Face } from '../lib/fontFaces'

/* Send script names rather than the text. A device missing the glyphs in
   the design cannot be relied on to show them in a warning either. */
const scripts = ['Arab', 'Cyrl', 'Grek', 'Hebr', 'Hani', 'Hira', 'Kana', 'Hang', 'Latn', 'Deva', 'Beng', 'Thai']
function excludedScripts(letters: string) {
  return scripts.filter((script) => new RegExp('\\p{Script=' + script + '}', 'u').test(letters))
}

type Subset = { face: FontFace; style: string; min: number; max: number }

/* CSSOM serializes unicode-range as U+xx or U+xx-yy. Only exclusions
   are conclusive: even a loaded file may lack glyphs inside its ranges.
   Read each subset once, without starting downloads for unused scripts. */
function coverage(subsets: Subset[], sample: string, variant: Face, exact: boolean) {
  const letters = [...new Set(sample)].filter((char) => /[\p{L}\p{N}]/u.test(char)).slice(0, 128)
  const codes = letters.map((char) => char.codePointAt(0)!)
  const weight = Number(variant.weight)
  const declared = codes.map(() => false)
  // Overlapping subsets count once. A loaded replacement takes priority over
  // an older failed file for the same characters.
  const states: Record<FontFaceLoadStatus, number> = { unloaded: 1, error: 2, loading: 3, loaded: 4 }
  const status = codes.map(() => 0)
  let allFailed = true
  for (const { face, style, min, max } of subsets) {
    // When the request is unavailable, only family-wide exclusions are certain.
    // Load status always belongs to the variant the controls would suggest.
    const matches = style === variant.style && weight >= min && weight <= max
    if (exact && !matches) continue
    const state = states[face.status]
    if (matches && state !== states.error) allFailed = false
    if (!codes.length) continue
    for (const match of face.unicodeRange.matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)) {
      const first = match[1]!
      const start = parseInt(first.replaceAll('?', '0'), 16)
      const end = parseInt(match[2] ?? first.replaceAll('?', 'F'), 16)
      codes.forEach((code, index) => {
        if (code < start || code > end) return
        declared[index] = true
        if (matches) status[index] = Math.max(state, status[index]!)
      })
    }
  }
  const excluded = letters.filter((_, i) => !declared[i]).join('')
  const fontLoad = status.includes(states.error) ? 'error' : status.includes(states.loading) ? 'loading' : undefined
  // Unused subsets should not raise a load warning. Still withhold a
  // correction when every file for that variant has failed.
  return {
    fontLoad,
    fontExcluded: excluded ? excludedScripts(excluded) : undefined,
    fontVariantFailed: !exact && allFailed,
  } as const
}

export function inspectFonts(fontFamily: string, weight: string, style: string, sample: string) {
  const family = fontName(fontFamily).toLowerCase()
  const families = new Set<string>()
  const active = new Set<string>()
  const variants = new Map<string, Face>()
  const subsets: Subset[] = []
  document.fonts.forEach((face) => {
    if (!families.has(face.family)) {
      families.add(face.family)
      if (fontName(face.family).toLowerCase() === family) active.add(face.family)
    }
    if (!active.has(face.family)) return
    const { min, max } = weightRange(face.weight)
    const faceStyle = face.style.split(' ')[0]!
    const range = min === max ? String(min) : min + ' ' + max
    variants.set(faceStyle + range, { style: faceStyle, weight: range })
    subsets.push({ face, style: faceStyle, min, max })
  })
  const fontFaces = [...variants.values()]
  const variant = nearestFace(fontFaces, style, weight)
  const exact = variant?.style === style && variant.weight === weight
  return {
    fontFamilies: [...families],
    fontFaces,
    ...(variant && (sample || !exact) ? coverage(subsets, sample, variant, exact) : {}),
  }
}
