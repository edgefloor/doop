import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import * as actions from '../server/actions.ts'
import { revealSteps, startReveal, finishReveal, memoryStreams } from '../server/actions/playback.ts'
import { store } from '../server/store.ts'
import { broadcast } from '../server/realtime/broadcast.ts'
import { joinRoom } from '../server/realtime/join.ts'
import { connectionFor, leaveConnection } from '../server/realtime/rooms.ts'
import type { ServerMessage } from '../shared/types.ts'

vi.mock('../server/access.ts', () => ({
  canvasRole: async () => 'view',
  canvasAccessFor: async () => ({ role: 'view', approver: false }),
}))
vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  saveFrame: () => {},
  readComments: async () => [],
  readTasks: async () => ({ tasks: [], feedback: [] }),
}))

afterEach(() => vi.restoreAllMocks())

function visitor() {
  const { id: canvasId } = store.createCanvas('Joining')
  const messages: ServerMessage[] = []
  const socket = {
    readyState: Number(WebSocket.OPEN),
    send: (data: string) => messages.push(JSON.parse(data) as ServerMessage),
    closed: undefined as number | undefined,
    close: (code?: number) => {
      socket.closed = code
      socket.readyState = WebSocket.CLOSED
      leaveConnection(ws)
    },
  }
  const ws = socket as unknown as WebSocket
  const session = Promise.resolve({ user: { id: 'ada', name: 'Ada' }, session: {} }) as Parameters<typeof joinRoom>[2]
  const join = () =>
    joinRoom(ws, { type: 'join', canvasId, clientId: 'a', name: 'Ada', kind: 'user', composesFrames: true }, session)
  return { canvasId, ws, join, messages, closed: () => socket.closed }
}

it('sends init before any room updates when a broadcast lands during the feedback read', async () => {
  const { canvasId, ws, join, messages } = visitor()
  const cursor = { type: 'cursor', clientId: 'b', x: 1, y: 2 } as const
  vi.spyOn(actions, 'feedback').mockImplementationOnce(async () => {
    await Promise.resolve()
    broadcast(canvasId, cursor)
    return []
  })
  await join()
  broadcast(canvasId, cursor)
  expect(messages.map((message) => message.type)).toEqual(['init', 'cursor'])
  ws.close()
})

it('never registers a socket that closes while its tasks are loading', async () => {
  const { ws, join, messages } = visitor()
  let registered = false
  vi.spyOn(actions, 'tasks').mockImplementationOnce(async () => {
    registered = !!connectionFor(ws)
    ws.close()
    return []
  })
  await join()
  expect(registered).toBe(false)
  expect(connectionFor(ws)).toBeUndefined()
  expect(messages).toEqual([])
})

it('closes a join whose canvas cannot be read, so the browser retries instead of showing it empty', async () => {
  const { join, messages, closed } = visitor()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('the canvas actor cannot be reached'))
  await join()
  expect(closed()).toBe(1011)
  expect(messages).toEqual([])
})

it('reveals body content first even when styles and image attributes dominate the document', () => {
  const head = `<head><style>/* <body> ${'x'.repeat(3000)} */</style></head>`
  const hero = `<img alt="one > two" src="${'a'.repeat(500)}">`
  const html = `${head}<body><h1>Title</h1>${hero}<p>Detail</p></body>`
  const steps = revealSteps(html, 0)
  expect(html.slice(0, steps[0])).toBe(head + '<body><h1>Title')
  expect(html.slice(0, steps[1])).toContain(hero)
  expect(steps.at(-1)).toBe(html.length)
  expect(revealSteps('<p>Hello</p>'.repeat(5000), 0).length).toBeLessThanOrEqual(30)
  expect(html.slice(0, revealSteps(html, steps[0]!)[0])).toContain(hero)
})

it('joins mid-reveal and mid-append with only the open canvas’s public stream identities', async () => {
  const { canvasId, ws, join, messages } = visitor()
  const actor = { name: 'Design', kind: 'agent' as const, color: '#123', owner: 'Private', agentKey: 'design' }
  const reveal = store.createFrame(canvasId, { name: 'Reveal' }, 'Ada')!
  const append = store.createFrame(canvasId, { name: 'Append' }, 'Ada')!
  const other = store.createFrame(store.createCanvas('Other').id, { name: 'Elsewhere' }, 'Ada')!
  startReveal(reveal, actor, 0)
  startReveal(other, actor, 0)
  memoryStreams.keepStream(append.id, {
    actor,
    escaped: false,
    lastActivity: Date.now(),
    base: 'private',
    tail: '',
    issues: [],
    renames: [],
  })
  try {
    await join()
    const badge = { name: 'Design', color: '#123', agentKey: 'design' }
    const init = messages[0]
    expect(init?.type === 'init' && init.streams).toEqual({ [append.id]: badge, [reveal.id]: badge })
  } finally {
    ws.close()
    finishReveal(reveal.id)
    finishReveal(other.id)
    memoryStreams.dropStream(append.id)
  }
})
