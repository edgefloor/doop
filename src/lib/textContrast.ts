import { hexToRgb, rgbToHex } from '../../shared/cmyk'
import { hslToRgb, rgbToHsl } from './colorChannels'

type RGB = [number, number, number]
type Color = { rgb: RGB; alpha: number }
type Layer = Color & { opacity: number }

function parseColor(value: string): Color | null {
  const css = value.trim()
  const hex = hexToRgb(css)
  if (hex) return { rgb: hex, alpha: 1 }

  // Computed sRGB colors serialize with numeric channels and comma separators.
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i.exec(css)
  if (!match) return null
  const rgb: RGB = [Number(match[1]), Number(match[2]), Number(match[3])]
  const alpha = Number(match[4] ?? 1)
  if (rgb.some((n) => n > 255) || alpha > 1) return null
  return { rgb, alpha }
}

// Work in premultiplied sRGB. Each background fills the uncovered part of the
// pixel, then the element's opacity fades the whole group into its parent.
function composite(layers: Layer[], [r, g, b]: RGB, alpha: number): RGB {
  let red = r * alpha
  let green = g * alpha
  let blue = b * alpha
  for (const { rgb, alpha: backgroundAlpha, opacity } of layers) {
    const weight = (1 - alpha) * backgroundAlpha
    red = (red + rgb[0] * weight) * opacity
    green = (green + rgb[1] * weight) * opacity
    blue = (blue + rgb[2] * weight) * opacity
    alpha = (alpha + weight) * opacity
  }
  return [red, green, blue]
}

function luminance([r, g, b]: RGB) {
  function linear(channel: number) {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function displayHex([r, g, b]: RGB) {
  return rgbToHex([Math.round(r), Math.round(g), Math.round(b)])
}

function suggest(rgb: RGB, passes: (candidate: RGB) => boolean) {
  const [hue, saturation, lightness] = rgbToHsl(rgb)
  const at = (l: number) => hslToRgb([hue, saturation, l])
  let nearest: number | null = null
  for (let passing of [0, 100]) {
    if (!passes(at(passing))) continue
    // Search both directions, testing the exact bytes that the picker will apply.
    let failing = lightness
    while (Math.abs(passing - failing) > 0.01) {
      const mid = (passing + failing) / 2
      if (passes(at(mid))) passing = mid
      else failing = mid
    }
    if (nearest === null || Math.abs(passing - lightness) < Math.abs(nearest - lightness)) nearest = passing
  }
  return nearest === null ? null : rgbToHex(at(nearest))
}

/** Layers run from the text element outwards. The suggestion is a source
 * color to apply with the original alpha. Swatches show the composited pixels. */
export function textContrast(
  color: string,
  layers: readonly { background: string; opacity: number }[],
  target: number,
) {
  const text = parseColor(color)
  if (!text || !Number.isFinite(target) || target < 1) return null

  const stack: Layer[] = []
  let opaque = false
  for (const { background, opacity } of layers) {
    const paint = parseColor(background)
    if (!paint || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) return null
    stack.push({ ...paint, opacity })
    // An outer group can expose the backdrop again, even after a solid fill.
    opaque = opacity === 1 && (opaque || paint.alpha === 1)
  }
  if (!opaque) return null

  const background = composite(stack, text.rgb, 0)
  const foreground = composite(stack, text.rgb, text.alpha)
  const base = luminance(background)
  function contrast(pixel: RGB) {
    const ink = luminance(pixel)
    return (Math.max(ink, base) + 0.05) / (Math.min(ink, base) + 0.05)
  }
  const ratio = contrast(foreground)
  const passes = (rgb: RGB) => contrast(composite(stack, rgb, text.alpha)) >= target
  return {
    ratio,
    background: displayHex(background),
    foreground: displayHex(foreground),
    suggestion: ratio >= target ? null : suggest(text.rgb, passes),
  }
}
