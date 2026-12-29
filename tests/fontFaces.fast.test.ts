import { expect, it } from 'vitest'
import { fontName, nearestFace, withFallbacks } from '../src/lib/fontFaces'

it('changes the primary family without discarding other scripts or duplicating a fallback', () => {
  const family = '"Studio, Text", "Arabic, Display", "CJK Sans", serif'
  expect(fontName(family)).toBe('Studio, Text')
  expect(withFallbacks('"Inter", sans-serif', family)).toBe('"Inter", "Arabic, Display", "CJK Sans", serif')
  expect(withFallbacks('"CJK Sans", sans-serif', family)).toBe('"CJK Sans", "Arabic, Display", serif')
  expect(withFallbacks('"Lora", serif', 'Inter, sans-serif')).toBe('"Lora", serif')
})

it('preserves intermediate weights and prefers the matching style when suggesting a correction', () => {
  const faces = [
    { style: 'normal', weight: '700' },
    { style: 'italic', weight: '270 610' },
  ]
  expect(nearestFace(faces, 'italic', '475')).toEqual({ style: 'italic', weight: '475' })
  expect(nearestFace(faces, 'italic', '700')).toEqual({ style: 'italic', weight: '610' })
  expect(nearestFace(faces, 'normal', '475')).toEqual({ style: 'normal', weight: '700' })
  expect(nearestFace([], 'normal', '400')).toBeUndefined()
})

it('uses CSS weight search order when numeric proximity would check the wrong file', () => {
  function fallback(weight: string, ...weights: string[]) {
    return nearestFace(
      weights.map((weight) => ({ weight, style: 'normal' })),
      'normal',
      weight,
    )?.weight
  }
  expect(fallback('600', '500', '800')).toBe('800')
  expect(fallback('300', '400', '100')).toBe('100')
  expect(fallback('450', '440', '490 700')).toBe('490')
  expect(fallback('500', '300 400', '510')).toBe('400')
})
