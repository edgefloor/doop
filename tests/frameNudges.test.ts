// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'
import { api, ApiError } from '../src/lib/api'
import { frameNudges } from '../src/lib/frameNudges'
import { clearHistory, redo, undo } from '../src/lib/history'
import { useStore } from '../src/lib/store'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const board: Frame = {
  id: 'a',
  name: 'Board',
  canvasId: 'c',
  x: 10,
  y: 30,
  width: 120,
  height: 100,
  html: '<body><main>April</main></body>',
  createdAt: 0,
  updatedAt: 1,
  updatedBy: 'Tester',
}
const shape = {
  ...board,
  id: 'b',
  x: 220,
  html: '<body data-tondo-canvas-element="true"><div id="shape"></div></body>',
}
const current = (id: string) => useStore.getState().canvas!.frames.find((frame) => frame.id === id)!

beforeEach(() => {
  clearHistory()
  const locked = { ...board, id: 'locked', locked: true }
  const lockedShape = { ...shape, id: 'lockedShape', html: shape.html.replace('<div ', '<div data-tondo-locked="" ') }
  useStore.getState().setCanvas({
    id: 'c',
    name: 'Canvas',
    frames: [board, shape, locked, lockedShape],
    createdAt: 0,
    updatedAt: 0,
  })
  useStore.getState().select('a')
  useStore.setState({ notice: null })
  vi.spyOn(api, 'updateFrame').mockImplementation(async (id, patch) => ({ ...current(id), ...patch }))
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('moves unlocked members together and settles the preview before undo', async () => {
  const nudge = frameNudges()
  useStore.getState().selectMany(['a', 'b', 'locked', 'lockedShape'])
  nudge.move(1, 0)
  nudge.move(0, -10)
  expect(current('a')).toMatchObject({ x: 11, y: 20 })
  expect(current('b')).toMatchObject({ x: 221, y: 20 })
  expect(current('locked')).toMatchObject({ x: 10, y: 30 })
  expect(current('lockedShape')).toMatchObject({ x: 220, y: 30 })
  expect(api.updateFrame).not.toHaveBeenCalled()
  const pending = undo()
  await Promise.resolve()
  nudge.flush()
  await pending
  expect(current('a')).toMatchObject({ x: 10, y: 30 })
  expect(current('b')).toMatchObject({ x: 220, y: 30 })
  await redo()
  expect(current('a')).toMatchObject({ x: 11, y: 20 })
  expect(current('b')).toMatchObject({ x: 221, y: 20 })
  expect(api.updateFrame).toHaveBeenCalledTimes(6)
})

it('moves the standalone shell only for its root, without touching the document', () => {
  const nudge = frameNudges()
  const s = useStore.getState()
  s.pickElement({ frameId: 'a', selector: 'main' })
  expect(nudge.move(1, 0)).toBe(false)
  s.select('b')
  s.pickElement({ frameId: 'b', selector: '#shape' })
  expect(nudge.move(-10, 0)).toBe(true)
  nudge.flush()
  expect(api.updateFrame).toHaveBeenCalledWith('b', { x: 210, y: 30 })
  expect(current('b').html).toBe(shape.html)
  expect(useStore.getState().selectedElement?.selector).toBe('#shape')
})

it('keeps a round trip out of history and leaves an earlier redo intact', async () => {
  const nudge = frameNudges()
  nudge.move(10, 0)
  nudge.flush()
  await undo()
  nudge.move(0, 1)
  nudge.move(0, -1)
  nudge.flush()
  await redo()
  expect(current('a').x).toBe(20)
  expect(api.updateFrame).toHaveBeenCalledTimes(3)
})

it('respects a new lock, a newer position, and the end of the visit during a preview', () => {
  const nudge = frameNudges()
  const s = useStore.getState()
  s.selectMany(['a', 'b'])
  nudge.move(10, 0)
  s.patchFramesLocal({ a: { locked: true }, b: { x: 350 } })
  nudge.flush()
  expect(current('a').x).toBe(10)
  expect(current('b').x).toBe(350)
  nudge.move(0, 1)
  clearHistory()
  nudge.flush()
  expect(api.updateFrame).not.toHaveBeenCalled()
})

it('reports a refused save and keeps the local adjustment reversible', async () => {
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: 'Frame changed' })))
  const nudge = frameNudges()
  nudge.move(10, 0)
  nudge.flush()
  await vi.waitFor(() => expect(useStore.getState().notice?.text).toBe('Frame changed'))
  expect(current('a').x).toBe(20)
  await undo()
  expect(current('a').x).toBe(10)
})
