import { expect, it } from 'vitest'
import { StagePreviewCache } from '../src/lib/stagePreviewCache'

const image = (size: number) => ({ naturalWidth: size, naturalHeight: size }) as HTMLImageElement

it.each([
  [128, 1024 * 1024],
  [1440, 100],
])('bounds bytes and pixels and evicts the least recently seen first (%i px, %i bytes)', (size, bytes) => {
  const cache = new StagePreviewCache()
  const tile = image(size)
  cache.put('a', tile, bytes)
  cache.put('b', tile, bytes)
  cache.put('b', tile, bytes)
  expect(cache.get('a')).toBe(tile)
  cache.put('c', tile, bytes)
  expect(cache.get('b')).toBeUndefined()
  cache.put('large', image(2100), 1024)
  expect(cache.get('large')).toBeUndefined()
  expect(cache.get('c')).toBe(tile)
  expect(cache.get('a')).toBe(tile)
})

it('bounds the number of tiny previews too', () => {
  const cache = new StagePreviewCache()
  const tiny = image(16)
  for (let i = 0; i <= 256; i++) cache.put(String(i), tiny, 50)
  expect(cache.get('0')).toBeUndefined()
  expect(cache.get('1')).toBe(tiny)
})

it('charges attached covers and in-flight decodes to the same budget as detached images', () => {
  const cache = new StagePreviewCache()
  const cover = Object.assign(image(1400), { parentNode: {} })
  const oldScope = {}
  const newScope = {}
  cache.put('cover', cover, 700_000, oldScope)
  cache.put('detached', image(1400), 700_000, oldScope)
  const release = cache.reserve(1400 ** 2, 700_000)
  expect(release).toBeDefined()
  expect(cache.get('detached', oldScope)).toBeUndefined()
  expect(cache.reserve(600 ** 2, 1)).toBeUndefined()
  expect(cache.reserve(1, 700_000)).toBeUndefined()
  expect(cache.get('cover', oldScope)).toBeUndefined()
  release!()
  expect(cache.put('new', image(1400), 700_000, newScope)).toBe(true)
  Object.assign(cover, { parentNode: null })
  expect(cache.get('cover', newScope)).toBeUndefined()
  expect(cache.get('cover', oldScope)).toBe(cover)
  expect(cache.reserve(2048 ** 2, 1)).toBeDefined()
  expect(cache.get('cover', oldScope)).toBeUndefined()
})

it('rejects oversized decodes without displacing a reusable preview', () => {
  const cache = new StagePreviewCache()
  const tile = image(16)
  cache.put('tile', tile, 100)
  expect(cache.reserve(2048 ** 2 + 1, 1)).toBeUndefined()
  expect(cache.reserve(1, 2 * 1024 * 1024 + 1)).toBeUndefined()
  expect(cache.get('tile')).toBe(tile)
})

it('resumes a blocked decode only after the cover is released, respecting cancelled work', async () => {
  const cache = new StagePreviewCache()
  const cover = Object.assign(image(2048), { parentNode: {} })
  cache.put('cover', cover, 100)
  const resumed: string[] = []
  cache.whenAvailable(1024, 20, () => resumed.push('visible'))
  const cancel = cache.whenAvailable(1024, 20, () => resumed.push('obsolete'))
  cache.changed()
  await Promise.resolve()
  expect(resumed).toEqual([])
  cancel()
  Object.assign(cover, { parentNode: null })
  cache.changed()
  await Promise.resolve()
  expect(resumed).toEqual(['visible'])
  expect(cache.reserve(1024, 20)).toBeDefined()
})

it('drops invalidated tiles immediately and their covers as soon as they detach', async () => {
  const cache = new StagePreviewCache()
  const scope = {}
  const cover = Object.assign(image(128), { parentNode: {} })
  cache.put('tile', image(256), 100, scope)
  cache.put('cover', cover, 100, scope)
  cache.setScope({})
  await Promise.resolve()
  expect(cache.get('tile', scope)).toBeUndefined()
  expect(cache.reserve(2048 ** 2, 1)).toBeUndefined()
  Object.assign(cover, { parentNode: null })
  cache.changed()
  await Promise.resolve()
  expect(cache.get('cover', scope)).toBeUndefined()
})

it('retains a full-budget tile through cancellation and only permits one overlapping decode', () => {
  const cache = new StagePreviewCache()
  const removed: string[] = []
  const tile = Object.assign(image(2048), {
    parentNode: {},
    remove: () => removed.push('tile'),
    removeAttribute: (name: string) => removed.push(name),
  })
  cache.put('tile', tile, 1024 * 1024)
  expect(cache.encodedRoom(null)).toBe(1024 * 1024)
  expect(cache.encodedRoom(tile)).toBe(2 * 1024 * 1024)
  expect(cache.reserve(2048 ** 2, 20, image(16))).toBeUndefined()
  expect(removed).toEqual([])
  const release = cache.reserve(2048 ** 2, 20, tile)
  expect(release).toBeDefined()
  expect(removed).toEqual([])
  expect(cache.reserve(2048 ** 2, 20, tile)).toBeUndefined()
  release!()
  expect(cache.get('tile', undefined, tile.parentNode as HTMLElement)).toBe(tile)
  Object.assign(tile, { parentNode: null })
  expect(cache.reserve(2048 ** 2, 2 * 1024 * 1024)).toBeDefined()
})

it('only reuses detached pixels of the same frame and page as a temporary cover', () => {
  const cache = new StagePreviewCache()
  const scope = {}
  const key = '/i/a.jpg?preview=stage&edge=128&v='
  const last = image(128)
  cache.put(key + '1', image(128), 100, scope)
  cache.put(key + '2', last, 100, scope)
  expect(cache.fallback('a', scope)).toBe(last)
  expect(cache.fallback('a', {})).toBeUndefined()
  expect(cache.fallback('b', scope)).toBeUndefined()
  expect(cache.get(key + '3', scope)).toBeUndefined()
  Object.assign(last, { parentNode: {} })
  expect(cache.fallback('a', scope)).not.toBe(last)
})
