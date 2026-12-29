// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask, Canvas } from '../shared/types'
import { api, ApiError } from '../src/lib/api'
import { useStore } from '../src/lib/store'
import { CardAction } from '../src/components/TaskActions'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const canvas = { id: 'c', role: 'edit', frames: [] } as unknown as Canvas
const queued: AgentTask = {
  id: 'poster',
  status: 'Revise the poster',
  startedAt: 1,
  agentName: '',
  queuedBy: 'Ana',
  color: '#333',
}
const stopped = { ...queued, failedAt: 2, failureReason: 'Stopped by Ana.' }
let root: Root
let host: HTMLElement
beforeEach(() => {
  useStore.setState({ canvas, flyTo: null, tasks: [stopped], limitWall: false, notice: null })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
})

function show(task: AgentTask) {
  act(() => root.render(<CardAction task={task} />))
  return host.querySelector('button')
}

it('keeps board actions for editors only and never offers retry on a closed card', () => {
  expect(show({ ...stopped, endedAt: 3 })).toBeNull()
  expect(show({ ...queued, queuedBy: undefined })).toBeNull()
  for (const role of ['view', 'comment'] as const) {
    act(() => useStore.setState({ canvas: { ...canvas, role } }))
    expect(show(queued)).toBeNull()
    expect(show(stopped)).toBeNull()
  }
})

it('stops an unclaimed card and accepts the response without a socket', async () => {
  const stop = vi.spyOn(api, 'stopCard').mockResolvedValue(stopped)
  useStore.setState({ tasks: [queued] })
  const button = show(queued)!
  expect(button.textContent).toBe('Stop')
  await act(async () => button.click())
  expect(stop).toHaveBeenCalledExactlyOnceWith('c', 'poster')
  expect(useStore.getState().tasks).toEqual([stopped])
})

it('tracks the first new design from Retry even when the room beats the response', async () => {
  const running = { ...queued, agentName: 'Doop', frameIds: ['new'] }
  vi.spyOn(api, 'retryCard').mockImplementation(async () => {
    useStore.getState().upsertTask(running)
    return queued
  })
  const button = show(stopped)!
  await act(async () => button.click())
  const frame = {
    id: 'new',
    name: 'Draft',
    canvasId: 'c',
    x: 30,
    y: 30,
    width: 400,
    height: 300,
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Doop',
    html: '',
  }
  act(() => useStore.getState().upsertFrame({ ...frame, id: 'unrelated' }))
  expect(useStore.getState().flyTo).toBeNull()
  act(() => useStore.getState().upsertFrame(frame))
  expect(useStore.getState().flyTo).toMatchObject({ frameId: 'new' })
})

it('guards retries across a remount and leaves a newer room update in place', async () => {
  let finish!: (value: AgentTask) => void
  const retry = vi.spyOn(api, 'retryCard').mockReturnValue(new Promise<AgentTask>((resolve) => (finish = resolve)))
  const version = useStore.getState().allowanceVersion
  const button = show(stopped)!
  expect(button.textContent).toBe('Retry')
  act(() => button.click())
  act(() => root.render(null))
  expect(show(stopped)!.disabled).toBe(true)
  act(() => host.querySelector('button')!.click())
  expect(retry).toHaveBeenCalledExactlyOnceWith('c', 'poster')
  const complete = { ...queued, agentName: 'Copywriter', endedAt: 4, reply: 'Finished.' }
  await act(async () => {
    useStore.getState().upsertTask(complete)
    finish(queued)
  })
  expect(useStore.getState().tasks).toEqual([complete])
  expect(useStore.getState().allowanceVersion).toBeGreaterThan(version)
})

it('leaves the failure in place and surfaces stale context and allowance errors', async () => {
  vi.spyOn(api, 'retryCard')
    .mockRejectedValueOnce(new ApiError(409, '{}'))
    .mockRejectedValueOnce(new ApiError(403, '{"error":"resident_limit"}'))
  const button = show(stopped)!
  await act(async () => button.click())
  expect(useStore.getState().notice?.text).toContain('selection or reference')
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(useStore.getState().limitWall).toBe(true)
  expect(useStore.getState().tasks).toEqual([stopped])
})
