import { afterEach, expect, it, vi } from 'vitest'
import { inspectFonts } from '../src/frame-runtime/fontInspection'

function face(status: FontFaceLoadStatus, unicodeRange: string, weight = '400', style = 'normal') {
  return { family: 'Studio', weight, style, status, unicodeRange }
}

function inspect(faces: ReturnType<typeof face>[], sample: string, weight = '900') {
  vi.stubGlobal('document', { fonts: faces })
  return inspectFonts('"Studio", serif', weight, 'normal', sample)
}

afterEach(() => vi.unstubAllGlobals())

it('reports the failed normal correction even when italic loaded the same letters', () => {
  const fonts = [face('error', 'U+00??'), face('loaded', 'U+00??', '700', 'italic')]
  const result = inspect(fonts, 'École')
  expect(result.fontLoad).toBe('error')
  expect(result.fontVariantFailed).toBe(true)
  expect(result.fontExcluded).toBeUndefined()
})

it('uses family-wide exclusions only for a missing variant and checks load status on its nearest weight', () => {
  const fonts = [face('loading', 'U+00??', '300 675'), face('loaded', 'U+00??, U+04??')]
  expect(inspect(fonts, 'AЯش')).toMatchObject({ fontLoad: 'loading', fontExcluded: ['Arab'] })
  expect(inspect(fonts, 'AЯش', '550')).toMatchObject({ fontLoad: 'loading', fontExcluded: ['Arab', 'Cyrl'] })
})

it('resolves overlapping subsets per letter and ignores unused failed subsets', () => {
  const fonts = [face('error', 'U+00??'), face('loaded', 'U+41'), face('error', 'U+04??')]
  const result = inspect(fonts, 'A')
  expect(result.fontLoad).toBeUndefined()
  expect(result.fontVariantFailed).toBe(false)
  expect(inspect(fonts, 'AB').fontLoad).toBe('error')
  expect(inspect(fonts, 'AЯ').fontLoad).toBe('error')
})

it('ignores a failure on a different variant even when that is the only one declaring a sampled script', () => {
  const fonts = [face('loaded', 'U+00??'), face('error', 'U+04??', '700', 'italic')]
  const result = inspect(fonts, 'AЯ')
  expect(result.fontLoad).toBeUndefined()
  expect(result.fontExcluded).toBeUndefined()
})

it('withholds a completely failed correction without warning about an unused subset', () => {
  const fonts = [face('error', 'U+04??'), face('loaded', 'U+00??', '700', 'italic')]
  const result = inspect(fonts, 'A')
  expect(result.fontLoad).toBeUndefined()
  expect(result.fontExcluded).toBeUndefined()
  expect(result.fontVariantFailed).toBe(true)
})
