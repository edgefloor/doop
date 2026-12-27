import type { BrandContent } from '../../../shared/brands.ts'
import { authoredCss, declarationsOnly, normalHex } from '../../authoredCss.ts'
import { BrandError } from './errors.ts'

/** Treat a capture strictly as data. Return only simple CSS values, never
 * captured HTML, remote font URLs, cookies, or the source URL. */
export function websiteProposal(html: string): BrandContent {
  const { sheets, inline } = authoredCss(html)
  const palette = new Map<string, number>()
  const families = new Map<string, number>()
  const sizes = new Map<string, number>()
  const spacing = new Map<string, number>()
  const add = (group: Map<string, number>, value: string) => {
    if (group.has(value) || group.size < 512) group.set(value, (group.get(value) ?? 0) + 1)
  }
  for (const css of [...inline, ...sheets]) {
    for (const [, family] of css.matchAll(/\bfont-family\s*:\s*["']?([\p{L}\p{N} _-]{1,80})["']?\s*(?=[,;!}]|$)/giu)) {
      if (family && !/^(?:inherit|unset|initial)$/i.test(family.trim()) && family.trim()) add(families, family.trim())
    }
    const clean = declarationsOnly(css)
    for (const [, prop, raw] of clean.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/g)) {
      if (!raw || !prop) continue
      for (const [value] of raw.matchAll(/#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([0-9.%+\-\s,/]{3,80}\)/gi)) {
        const color = value.startsWith('#') ? normalHex(value) : value
        if (color) add(palette, color)
      }
      if (!/^(?:font-size|(?:column-|row-)?gap|padding(?:-\w+)?|margin(?:-\w+)?)$/i.test(prop)) continue
      for (const [size] of raw.matchAll(/\b\d+(?:\.\d+)?(?:px|rem|em)\b/gi)) {
        if (parseFloat(size) > 0) add(prop === 'font-size' ? sizes : spacing, size)
      }
    }
  }
  function top(values: Map<string, number>, prefix: string, count: number) {
    return [...values]
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(([value], i) => ({ name: '--' + prefix + '-' + (i + 1), value }))
  }
  if (!palette.size && !families.size && !sizes.size && !spacing.size)
    throw new BrandError(422, 'No reusable styles found. Try a different page or start a kit manually.')
  return {
    colors: top(palette, 'color', 12),
    typography: [...top(families, 'font', 4), ...top(sizes, 'text', 6)],
    spacing: top(spacing, 'spacing', 8),
    logos: [],
    assets: [],
    components: [],
    guidelines: '',
    variants: [],
  }
}
