import { describe, expect, it } from 'vitest'
import { hexToRgb } from '../shared/cmyk'
import { colorWithAlpha } from '../src/lib/cssValues'
import { textContrast } from '../src/lib/textContrast'

const white = { background: '#ffffff', opacity: 1 }
const black = { background: '#000000', opacity: 1 }
const clear = { background: 'rgba(0, 0, 0, 0)', opacity: 1 }

describe('textContrast', () => {
  it('uses WCAG luminance in either direction and accepts an exact pass', () => {
    expect(textContrast('rgb(0, 0, 0)', [white], 21)).toEqual({
      ratio: 21,
      foreground: '#000000',
      background: '#ffffff',
      suggestion: null,
    })
    expect(textContrast('#FFFFFF', [black], 21)?.ratio).toBe(21)
    expect(textContrast('rgb(255, 0, 0)', [black], 4.5)?.ratio).toBeCloseTo(5.252, 10)
  })

  it('composites text over its own fill before applying nested group opacities', () => {
    const layers = [
      { background: 'rgba(0, 255, 0, 0.5)', opacity: 0.5 },
      { background: '#ffffff', opacity: 0.5 },
      { background: '#0000ff', opacity: 1 },
    ]
    const result = textContrast('rgba(255, 0, 0, .5)', layers, 4.5)
    expect(result).toMatchObject({ foreground: '#7060cf', background: '#6080df', suggestion: null })
    expect(result?.ratio).toBeCloseTo(1.3241710559969033, 10)
  })

  it('uses fractional channels and the unrounded ratio at the threshold', () => {
    const pass = textContrast('rgba(0, 0, 0, 0.535)', [white], 4.5)
    expect(pass).toMatchObject({ foreground: '#777777', suggestion: null })
    expect(pass?.ratio).toBeCloseTo(4.50520701855, 10)
    const fail = textContrast('rgba(0, 0, 0, 0.53468)', [white], 4.5)
    expect(fail?.ratio).toBeCloseTo(4.49998445756, 10)
    expect(fail?.ratio).toBeLessThan(4.5)
    expect(textContrast('rgba(255, 255, 255, .04)', [black], 3)?.ratio).toBeCloseTo(1.06191950464, 10)
  })

  it('requires an opaque backdrop even when many translucent fills round to opaque', () => {
    expect(textContrast('#ffffff', [], 3)).toBeNull()
    expect(textContrast('#ffffff', [clear], 3)).toBeNull()
    const translucent = { background: 'rgba(0, 0, 0, .5)', opacity: 1 }
    expect(textContrast('#ffffff', Array(60).fill(translucent), 3)).toBeNull()
    expect(textContrast('#ffffff', [black, { ...clear, opacity: 0.5 }], 3)).toBeNull()
    expect(textContrast('#ffffff', [black, clear], 3)?.ratio).toBe(21)
  })

  it('rejects unknown colors, invalid components and invalid opacity', () => {
    for (const color of ['#fff', 'red', 'oklch(0.5 0 0)', 'rgb(256,0,0)', 'rgba(0,0,0,1.1)', 'rgba(0,0,0,.)']) {
      expect(textContrast(color, [white], 3)).toBeNull()
      expect(textContrast('#ffffff', [{ background: color, opacity: 1 }], 3)).toBeNull()
    }
    for (const opacity of [-0.1, 1.1, NaN, Infinity]) {
      expect(textContrast('#ffffff', [{ ...clear, opacity }, white], 3)).toBeNull()
    }
    expect(textContrast('#ffffff', [black], NaN)).toBeNull()
  })

  it('finds nearby passing bytes by darkening or lightening the original hue', () => {
    expect(textContrast('#777777', [white], 4.5)?.suggestion).toBe('#767676')
    expect(textContrast('#777777', [white], 3)?.suggestion).toBeNull()
    expect(textContrast('#7777ff', [white], 4.5)?.suggestion).toBe('#6161ff')
    expect(textContrast('#000000', [black], 4.5)?.suggestion).toBe('#757575')
  })

  it('suggests a source color that still passes with the same text alpha and group opacity', () => {
    const layers = [{ ...clear, opacity: 0.8 }, white]
    const result = textContrast('rgba(160, 80, 80, 0.8)', layers, 4.5)
    expect(result?.ratio).toBeLessThan(4.5)
    const suggestion = result?.suggestion ?? ''
    expect(hexToRgb(suggestion)).not.toBeNull()
    const applied = textContrast(colorWithAlpha(suggestion, 0.8), layers, 4.5)
    expect(applied?.ratio).toBeGreaterThanOrEqual(4.5)
    expect(applied?.suggestion).toBeNull()
  })

  it('offers no fix when even the extreme colors cannot pass', () => {
    for (const opacity of [0, 0.5]) {
      const result = textContrast('#000000', [{ ...clear, opacity }, white], 4.5)
      expect(result?.suggestion).toBeNull()
    }
    expect(textContrast('rgba(0, 0, 0, 0)', [black], 3)).toMatchObject({ ratio: 1, suggestion: null })
    expect(textContrast('#777777', [{ background: '#777777', opacity: 1 }], 7)?.suggestion).toBeNull()
  })
})
