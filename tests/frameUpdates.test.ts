import { afterEach, expect, it, vi } from 'vitest'
import { FrameUpdates } from '../src/lib/frameUpdates'

afterEach(() => vi.unstubAllGlobals())

it('posts one background document per paint, prioritizes selection and discards stale work', () => {
  const turns = new Map<number, FrameRequestCallback>()
  let key = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    turns.set(++key, fn)
    return key
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => turns.delete(id))
  function paint() {
    const callbacks = [...turns.values()]
    turns.clear()
    for (const fn of callbacks) fn(0)
  }

  const queue = new FrameUpdates()
  const posted: string[] = []
  let selected = ''
  const enqueue = (id: string) =>
    queue.enqueue(
      () => posted.push(id),
      () => selected === id,
    )
  const cancel = enqueue('stale')
  enqueue('b')
  cancel()
  enqueue('a')
  enqueue('picked')
  selected = 'picked'
  paint()
  expect(posted).toEqual(['picked'])
  paint()
  expect(posted).toEqual(['picked', 'b'])
  paint()
  expect(posted).toEqual(['picked', 'b', 'a'])
  enqueue('disposed')
  queue.clear()
  expect(turns.size).toBe(0)
  paint()
  expect(posted).toEqual(['picked', 'b', 'a'])
})
