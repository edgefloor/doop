// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Stage } from '../src/components/Stage'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { useCamera } from '../src/lib/camera'
import { useStore } from '../src/lib/store'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const viewport = { pageId: 'one', x: -300, y: -400, zoom: 2, width: 800, height: 600 }
const peer = { clientId: 'ada', kind: 'user', name: 'Ada', color: '#123', viewport } as const
const agent = { clientId: 'agent:orbit', kind: 'agent', name: 'Orbit', color: '#456' } as const
const frame = {
  id: 'f',
  canvasId: 'c',
  pageId: 'two',
  name: 'Frame',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  html: '',
  hidden: true,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
}
const store = useStore.getState
const camera = () => useCamera.getState().viewport

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  store().setCanvas(
    {
      id: 'c',
      name: 'Test',
      createdAt: 1,
      updatedAt: 1,
      frames: [frame],
      pages: [
        { id: 'one', name: 'One' },
        { id: 'two', name: 'Two' },
      ],
    },
    ['one'],
  )
  store().setPresences([peer, agent])
  const div = document.body.appendChild(document.createElement('div'))
  const root = createRoot(div)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Stage onAddFrame={() => {}} hideTools />
      </TooltipProvider>,
    ),
  )
  Object.defineProperties(div.querySelector('.stage')!, {
    clientWidth: { value: viewport.width },
    clientHeight: { value: viewport.height },
  })
  act(() => store().setFollowing(peer.clientId))
  return () => {
    act(() => root.unmount())
    div.remove()
    store().setCanvas(null)
    vi.useRealTimers()
  }
})

function settle() {
  act(() => {
    vi.advanceTimersByTime(1000)
  })
}

it('keeps a pin in place even if the person being followed moves to a different page', () => {
  settle()
  expect(camera()).toEqual({ x: -300, y: -400, zoom: 2 })
  act(() => store().setOpenCommentThread('pin'))
  act(() => store().setPeerViewport(peer.clientId, { ...viewport, pageId: 'two' }))
  settle()
  expect(store()).toMatchObject({ following: null, activePageId: 'one', openCommentThreadId: 'pin' })
  expect(camera()).toEqual({ x: -300, y: -400, zoom: 2 })
  expect(useCamera.getState().source).toBe('follow')
})

it('hands a same-page jump the camera before a pending follow step can cancel it', () => {
  act(() => store().requestFlyToPoint(600, 700))
  settle()
  expect(camera()).toEqual({ x: -200, y: -400, zoom: 1 })
  expect(store().following).toBeNull()
})

it('keeps a point jump on another page when its frames arrive late', () => {
  act(() => {
    store().setActivePage('two')
    store().requestFlyToPoint(600, 700)
  })
  settle()
  act(() => store().setPageFrames('two', [frame]))
  expect(camera()).toEqual({ x: -200, y: -400, zoom: 1 })
  expect(store().following).toBeNull()
})

it('lets a new follow take over from a pending jump and follow the person between pages', () => {
  act(() => store().requestFlyToPoint(600, 700))
  act(() => store().setFollowing(peer.clientId))
  act(() => store().setOpenCommentThread(null))
  settle()
  act(() => store().setPeerViewport(peer.clientId, { ...viewport, pageId: 'two' }))
  settle()
  expect(store()).toMatchObject({ following: peer.clientId, activePageId: 'two' })
  expect(camera()).toEqual({ x: -300, y: -400, zoom: 2 })
})

it('follows the same agent frame to another page without a geometry change', () => {
  act(() => store().setEditing(agent.clientId, frame.id))
  act(() => store().setFollowing(agent.clientId))
  settle()
  expect(store().activePageId).toBe('two')
  act(() => store().upsertFrame({ ...frame, pageId: 'one' }))
  settle()
  expect(store()).toMatchObject({ following: agent.clientId, activePageId: 'one' })
})

it('leaves the camera still when switching to an idle agent and reading a pin', () => {
  const before = camera()
  act(() => store().setFollowing(agent.clientId))
  settle()
  expect(camera()).toBe(before)
  expect(store().following).toBe(agent.clientId)
  act(() => store().setOpenCommentThread('pin'))
  expect(store().following).toBeNull()
})

it('releases a person immediately for a valid frame jump, even on the current page', () => {
  act(() => store().setPeerViewport(peer.clientId, { ...viewport, pageId: 'two' }))
  expect(store().activePageId).toBe('two')
  act(() => store().requestFlyTo('gone'))
  expect(store().following).toBe(peer.clientId)
  act(() => store().requestFlyTo(frame.id))
  expect(store().following).toBeNull()
  expect(store().flyTo).toMatchObject({ frameId: frame.id })
})

it('stays on a page picked by the reader after further peer camera updates', () => {
  act(() => store().setActivePage('two'))
  act(() => store().setPeerViewport(peer.clientId, { ...viewport, x: 100 }))
  settle()
  expect(store()).toMatchObject({ following: null, activePageId: 'two' })
})
