// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest'
import { guardNavigation, listenForNavigation, navigate } from '../src/lib/navigate'

const files = '/?scope=all#recent'
const editor = '/c/drawing?page=details#frame'
const other = '/c/other?frame=hero'
const address = () => location.pathname + location.search + location.hash

function watchCanvas() {
  const path = location.pathname
  const routes: string[] = []
  const stop = listenForNavigation(() => routes.push(address()))
  const ask = vi.fn<(confirm: () => void) => void>()
  const unguard = guardNavigation((destination, proceed) => {
    if (destination.pathname === path) return proceed()
    ask(proceed)
  })
  onTestFinished(() => {
    unguard()
    stop()
  })
  return { routes, ask, unguard }
}

it.each(['back', 'forward'] as const)('cancels and then confirms browser %s without rewriting history', (direction) => {
  history.replaceState({ home: { sort: 'name' } }, '', files)
  navigate(editor)
  navigate(other)
  history.back()
  const length = history.length
  const destination = direction === 'back' ? files : other
  const { routes, ask, unguard } = watchCanvas()
  history[direction]()
  expect(ask).toHaveBeenCalledOnce()
  expect(address()).toBe(editor)
  expect(routes).toEqual([])
  expect(history.length).toBe(length)

  // Dismiss the first prompt and try the same move again.
  history[direction]()
  expect(address()).toBe(editor)
  ask.mock.lastCall![0]()
  expect(ask).toHaveBeenCalledTimes(2)
  expect(address()).toBe(destination)
  expect(routes).toEqual([destination])
  expect(history.length).toBe(length)
  unguard()

  history[direction === 'back' ? 'forward' : 'back']()
  expect(address()).toBe(editor)
  history.back()
  expect(address()).toBe(files)
  expect(history.state.home).toEqual({ sort: 'name' })
  history.go(2)
  expect(address()).toBe(other)
})

it('allows same-canvas popstate and asks only once for a confirmed link', () => {
  history.replaceState(null, '', editor)
  const { routes, ask } = watchCanvas()
  const page = '/c/drawing?page=cover'
  navigate(page)
  history.back()
  history.forward()
  navigate(other)
  expect(address()).toBe(page)
  expect(routes).toEqual([page, editor, page])
  ask.mock.lastCall![0]()
  expect(ask).toHaveBeenCalledOnce()
  expect(routes).toEqual([page, editor, page, other])
})

function mockNavigation() {
  let key = 'editor'
  const traverseTo = vi.fn((_key: string) => ({ finished: Promise.resolve() }))
  vi.stubGlobal('navigation', {
    get currentEntry() {
      return { key }
    },
    traverseTo,
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  function move(destination: string, delta: number) {
    key = destination
    history.go(delta)
  }
  return { move, traverseTo }
}

it('replays a multi-entry move after an early confirmation, using the original entry keys', () => {
  const { move, traverseTo } = mockNavigation()
  history.replaceState(null, '', files)
  navigate(other)
  navigate(editor)
  const { routes, ask } = watchCanvas()
  move('files', -2)
  expect(traverseTo).toHaveBeenCalledWith('editor')
  ask.mock.lastCall![0]()
  expect(traverseTo).toHaveBeenCalledTimes(1)
  move('editor', 2)
  expect(traverseTo).toHaveBeenLastCalledWith('files')
  expect(routes).toEqual([])
  move('files', -2)
  expect(routes).toEqual([files])
})

it('asks again if the browser aborted a confirmed traversal', async () => {
  const { move, traverseTo } = mockNavigation()
  history.replaceState(null, '', files)
  navigate(editor)
  const { routes, ask } = watchCanvas()
  move('files', -1)
  move('editor', 1)
  traverseTo.mockImplementationOnce(() => ({ finished: Promise.reject(new DOMException('Interrupted', 'AbortError')) }))
  ask.mock.lastCall![0]()
  expect(traverseTo).toHaveBeenLastCalledWith('files')
  await Promise.resolve()

  move('files', -1)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(routes).toEqual([])
  expect(traverseTo).toHaveBeenLastCalledWith('editor')
})
