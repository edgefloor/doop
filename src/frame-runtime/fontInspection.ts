import { fontName, weightRange, type Face } from '../lib/fontFaces'

/* Send script names rather than the text. A device missing the glyphs in
   the design cannot be relied on to show them in a warning either. */
const scripts = ['Arab', 'Cyrl', 'Grek', 'Hebr', 'Hani', 'Hira', 'Kana', 'Hang', 'Latn', 'Deva', 'Beng', 'Thai']
function excludedScripts(letters: string) {
  return scripts.filter((script) => new RegExp('\\p{Script=' + script + '}', 'u').test(letters))
}

/* CSSOM serializes unicode-range as U+xx or U+xx-yy. Only exclusions
   are conclusive: even a loaded file may lack glyphs inside its ranges.
   Read each subset once, without starting downloads for unused scripts. */
function coverage(faces: FontFace[], sample: string) {
  const letters = [...new Set(sample)].filter((char) => /[\p{L}\p{N}]/u.test(char)).slice(0, 128)
  const codes = letters.map((char) => char.codePointAt(0)!)
  // Overlapping subsets count once. A loaded replacement takes priority over
  // an older failed file for the same characters.
  const states: Record<FontFaceLoadStatus, number> = { unloaded: 1, error: 2, loading: 3, loaded: 4 }
  const covered = codes.map(() => 0)
  for (const face of faces) {
    const status = states[face.status]
    for (const match of face.unicodeRange.matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)) {
      const first = match[1]!
      const start = parseInt(first.replaceAll('?', '0'), 16)
      const end = parseInt(match[2] ?? first.replaceAll('?', 'F'), 16)
      codes.forEach((code, index) => {
        if (code >= start && code <= end) covered[index] = Math.max(status, covered[index]!)
      })
    }
  }
  const excluded = letters.filter((_, i) => !covered[i]).join('')
  const fontLoad = covered.includes(states.error) ? 'error' : covered.includes(states.loading) ? 'loading' : undefined
  return { fontLoad, fontExcluded: excluded ? excludedScripts(excluded) : undefined } as const
}

export function inspectFonts(fontFamily: string, weight: string, style: string, sample: string) {
  const family = fontName(fontFamily).toLowerCase()
  const families = new Set<string>()
  const active = new Set<string>()
  const variants = new Map<string, Face>()
  const matches: FontFace[] = []
  const all: FontFace[] = []
  document.fonts.forEach((face) => {
    if (!families.has(face.family)) {
      families.add(face.family)
      if (fontName(face.family).toLowerCase() === family) active.add(face.family)
    }
    if (!active.has(face.family)) return
    all.push(face)
    const { min, max } = weightRange(face.weight)
    const faceStyle = face.style.split(' ')[0]!
    const range = min === max ? String(min) : min + ' ' + max
    variants.set(faceStyle + range, { style: faceStyle, weight: range })
    if (faceStyle === style && Number(weight) >= min && Number(weight) <= max) matches.push(face)
  })
  // With no exact variant we can still identify scripts the entire family excludes.
  const ranges = matches.length ? matches : all
  return {
    fontFamilies: [...families],
    fontFaces: [...variants.values()],
    ...(sample && ranges.length ? coverage(ranges, sample) : {}),
  }
}
