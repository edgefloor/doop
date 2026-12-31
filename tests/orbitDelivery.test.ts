import { afterEach, it, expect, vi } from 'vitest'
import { beginAttempt, frameDelivery, acknowledgeRender, recentAttempts } from '../server/orbit/diagnostics.ts'
import { renderedFrame, trackFrameDelivery } from '../src/lib/frameDelivery.ts'
import { clientMessageSchema } from '../shared/roomSchemas.ts'
import type { WireFrame } from '../shared/types.ts'
afterEach(() => vi.unstubAllGlobals())

it('measures a delivered revision only after the iframe acknowledges it and the browser has a paint opportunity', () => {
  const actor = {},
    viewer = {},
    other = {}
  const trace = beginAttempt('chatgpt', actor)
  expect(frameDelivery({})).toBeUndefined()
  const delivery = frameDelivery(actor)!
  const token = delivery(viewer)
  const second = delivery(other)
  const callbacks: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => callbacks.push(f))
  vi.stubGlobal('document', { visibilityState: 'visible' })
  vi.stubGlobal('innerWidth', 800)
  vi.stubGlobal('innerHeight', 600)
  const frame = { id: 'private-frame', updatedAt: 2 } as WireFrame
  const iframe = {
    isConnected: true,
    closest: () => null,
    style: { visibility: '' },
    getBoundingClientRect: () => ({ width: 200, height: 100, top: 2, left: 3, right: 203, bottom: 102 }),
  } as unknown as HTMLIFrameElement
  const send = vi.fn((message) => {
    const parsed = clientMessageSchema.parse(message)
    if (parsed.type === 'frame:rendered') acknowledgeRender(viewer, parsed.receipt, parsed.clientMs)
  })
  trackFrameDelivery(frame, token, send)
  renderedFrame({ ...frame, updatedAt: 1 }, iframe)
  expect(callbacks).toHaveLength(0)
  renderedFrame(frame, iframe)
  callbacks.shift()!(0)
  expect(send).not.toHaveBeenCalled()
  acknowledgeRender(other, token, 0)
  trace.record('completed')
  const events = recentAttempts().find((e) => e.id === trace.id)!.events
  expect(events.at(-1)?.phase).toBe('completed')
  callbacks.shift()!(0)
  expect(send).toHaveBeenCalledOnce()
  expect(events.at(-1)?.phase).toBe('frame-rendered')
  acknowledgeRender(other, second, 0)
  acknowledgeRender(viewer, token, 0)
  expect(events.filter((e) => e.phase === 'frame-rendered')).toHaveLength(1)
  expect(JSON.stringify(events)).not.toContain('private-frame')
  expect(JSON.stringify(events)).not.toContain(token)
})

it('bounds large histories and pairs concurrent calls with their own outcomes', () => {
  const trace = beginAttempt('test')
  const tool = { name: 'test_prototype', input_schema: { type: 'object' as const, properties: { steps: {} } } }
  const step = { action: 'expect', frame_id: 'private-id', selector: 'private-selector', value: 'private text' }
  const call = (id: string) =>
    trace.tool(
      { id, type: 'tool_use', name: tool.name, input: { steps: Array(64).fill(step), 'private-key': 'secret' } },
      tool,
      'direct',
    )
  for (let i = 0; i < 130; i++) call(String(i))(false)
  const first = call('first')
  const second = call('second')
  trace.reject('first', { stage: 'playback', step: 29 })
  second(false)
  first(true)
  trace.record('completed')
  const events = recentAttempts().find((e) => e.id === trace.id)!.events
  expect(events[0]?.phase).toBe('started')
  expect(events[1]!.seq).toBeGreaterThan(2)
  const [a, b, doneB, doneA, end] = events.slice(-5)
  expect(doneA).toMatchObject({ call: a!.call, error: true, failure: { stage: 'playback', step: 29 } })
  expect(doneB).toMatchObject({ call: b!.call, error: false })
  expect(end?.phase).toBe('completed')
  expect(Buffer.byteLength(JSON.stringify(events))).toBeLessThanOrEqual(256 * 1024)
  expect(JSON.stringify(events)).not.toMatch(/secret|private/)
})
