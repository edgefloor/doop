import { expect, it } from 'vitest'
import { applyStorageChange } from '../shared/prototypeStorage.ts'

it('bounds player storage and accepts only strings, including keys named after object properties', () => {
  const data = new Map<string, string>()
  expect(applyStorageChange(data, { key: '__proto__', value: 'ok' })).toBe(true)
  expect(applyStorageChange(data, { key: 'abc', value: 'x'.repeat(32768) })).toBe(false)
  expect(applyStorageChange(data, { key: 'x'.repeat(32769), value: null })).toBe(false)
  const unexpected = { key: null, extra: 'unexpected' }
  expect(applyStorageChange(data, unexpected)).toBe(false)
  expect(applyStorageChange(data, { key: 'abc', value: 42 as unknown as string })).toBe(false)
  for (let i = 1; i < 128; i++) expect(applyStorageChange(data, { key: String(i), value: '' })).toBe(true)
  expect(applyStorageChange(data, { key: 'overflow', value: '' })).toBe(false)
  expect(applyStorageChange(data, { key: '1', value: 'next' })).toBe(true)
  expect(data.get('__proto__')).toBe('ok')
  expect(applyStorageChange(data, { key: null })).toBe(true)
  expect(data.size).toBe(0)
})
