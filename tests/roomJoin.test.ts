import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import * as actions from '../server/actions.ts'
import { memoryStreams } from '../server/actions/playback.ts'
import { store } from '../server/store.ts'
import { agentTouch, agentsInRoom, broadcastAction } from '../server/realtime/presence.ts'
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

function visitor(canvasId = store.createCanvas('Joining').id, clientId = 'a') {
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
    joinRoom(ws, { type: 'join', canvasId, clientId, name: 'Ada', kind: 'user', composesFrames: true }, session)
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

it('joins mid-append with only the open canvas’s public stream identities', async () => {
  const { canvasId, ws, join, messages } = visitor()
  const actor = { name: 'Design', kind: 'agent' as const, color: '#123', owner: 'Private', agentKey: 'design' }
  const append = store.createFrame(canvasId, { name: 'Append' }, 'Ada')!
  const other = store.createFrame(store.createCanvas('Other').id, { name: 'Elsewhere' }, 'Ada')!
  for (const frame of [append, other])
    memoryStreams.keepStream(frame.id, {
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
    expect(init?.type === 'init' && init.streams).toEqual({ [append.id]: badge })
  } finally {
    ws.close()
    memoryStreams.dropStream(other.id)
    memoryStreams.dropStream(append.id)
  }
})

it('shares a measured target across viewers and rejoin, dropping superseded inspection replies', async () => {
  const first = visitor()
  const { canvasId } = first
  const second = visitor(canvasId, 'b')
  const later = visitor(canvasId, 'c')
  const agent = { name: 'Artist', agentKey: 'one' }
  const frame = store.createFrame(canvasId, { name: 'Ad' }, 'Ada')!
  const read = { kind: 'read' as const, updatedAt: frame.updatedAt }
  try {
    await first.join()
    await second.join()
    const old = agentTouch(canvasId, agent, frame.id, 'Checking', read)
    const current = agentTouch(canvasId, agent, frame.id, 'Checking', { ...read })
    current?.({ x: 71, y: 29 })
    old?.({ x: 0, y: 0 })
    agentTouch(canvasId, agent, undefined, 'Writing a script')
    const expected = { ...read, point: { x: 71, y: 29 } }
    const focusMessages = (viewer: ReturnType<typeof visitor>) => viewer.messages.filter((m) => m.type === 'editing')
    expect(focusMessages(first)).toEqual(focusMessages(second))
    expect(focusMessages(first).at(-1)).toMatchObject({ frameId: frame.id, focus: expected })
    await later.join()
    const init = later.messages[0]
    expect(init?.type === 'init' && init.presences.find((p) => p.kind === 'agent')).toMatchObject({
      activeFrameId: frame.id,
      focus: expected,
      status: 'Writing a script',
    })
    agentTouch(canvasId, agent, null, null)
    current?.({ x: 1, y: 1 })
    expect(agentsInRoom(canvasId)[0]?.activeFrameId).toBeNull()
    expect(agentsInRoom(canvasId)[0]?.focus).toBeUndefined()
  } finally {
    for (const v of [first, second, later]) v.ws.close()
  }
})

it('coalesces a burst per agent and never replays a queued move after completion', async () => {
  const { canvasId, join, ws, messages } = visitor()
  await join()
  vi.useFakeTimers()
  const a = { name: 'Claude', agentKey: 'a' }
  const b = { name: 'Claude', agentKey: 'b' }
  try {
    agentTouch(canvasId, a, 'first')
    agentTouch(canvasId, a, 'intermediate')
    const refine = agentTouch(canvasId, a, 'last', undefined, { kind: 'read', updatedAt: 10 })
    agentTouch(canvasId, b, 'independent')
    refine?.({ x: 11, y: 31 })
    expect(agentsInRoom(canvasId).map((p) => p.activeFrameId)).toEqual(['first', 'independent'])
    vi.advanceTimersByTime(500)
    expect(messages.filter((m) => m.type === 'editing')).toEqual([
      {
        type: 'editing',
        clientId: 'agent:a',
        frameId: 'last',
        focus: { kind: 'read', updatedAt: 10, point: { x: 11, y: 31 } },
      },
    ])
    agentTouch(canvasId, a, 'queued')
    agentTouch(canvasId, a, null, null)
    vi.advanceTimersByTime(500)
    expect(agentsInRoom(canvasId).map((p) => p.activeFrameId)).toEqual([null, 'independent'])
  } finally {
    vi.useRealTimers()
    ws.close()
  }
})

it('reserves only committed blank agent frames across rejoin and releases each independently', async () => {
  const first = visitor()
  const { canvasId } = first
  const other = visitor(canvasId, 'b')
  const agent = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'one' })
  const person = actions.resolveActor({ name: 'Ada', kind: 'user' })
  actions.wire(broadcastAction, agentTouch)
  try {
    await first.join()
    agentTouch(canvasId, agent, 'previous', 'Working')
    const a = actions.createFrame(canvasId, { name: 'One', html: '' }, agent)!
    const b = actions.createFrame(canvasId, { name: 'Two', html: '' }, agent)!
    const c = actions.createFrame(canvasId, { name: 'Three', html: '' }, agent)!
    actions.createFrame(canvasId, { name: 'Mine', html: '' }, person)
    const reserved = () => agentsInRoom(canvasId).find((p) => p.agentKey === 'one')?.draftFrameIds
    expect(reserved()).toEqual([a.id, b.id, c.id])
    expect(agentsInRoom(canvasId)[0]?.activeFrameId).toBe('previous')
    const created = first.messages.findIndex((m) => m.type === 'frame:created')
    expect(first.messages.slice(0, created)).toContainEqual(
      expect.objectContaining({ type: 'presence:join', presence: expect.objectContaining({ draftFrameIds: [a.id] }) }),
    )
    await other.join()
    const init = other.messages[0]
    expect(init?.type === 'init' && init.presences.find((p) => p.agentKey === 'one')?.draftFrameIds).toEqual(reserved())
    broadcastAction(canvasId, { type: 'frame:updated', frame: { ...a, html: undefined }, actor: agent })
    expect(reserved()).toHaveLength(3)
    broadcastAction(canvasId, { type: 'frame:updated', frame: { ...a, html: '<main>Content</main>' }, actor: person })
    expect(reserved()).toEqual([b.id, c.id])
    broadcastAction(canvasId, { type: 'frame:deleted', frameId: b.id, actor: person })
    expect(reserved()).toEqual([c.id])
    agentTouch(canvasId, agent, null, null)
    expect(reserved()).toBeUndefined()
    expect(agentsInRoom(canvasId)[0]?.activeFrameId).toBeNull()
  } finally {
    first.ws.close()
    other.ws.close()
    actions.wire(
      () => {},
      () => {},
    )
  }
})

it('keeps script previews in the reserving presence and yields to committed room writes', async () => {
  const { canvasId, join, ws, messages } = visitor()
  const actor = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'draft-artist' })
  const { draftProgress } = await import('../server/resident/progress.ts')
  const { guestPresence } = await import('../server/realtime/broadcast.ts')
  actions.wire(broadcastAction, agentTouch)
  try {
    await join()
    const frame = actions.createFrame(canvasId, { name: 'Draft', html: '' }, actor)!
    const existing = actions.createFrame(canvasId, { name: 'Existing', html: '<main>Saved</main>' }, actor)!
    const presence = () => agentsInRoom(canvasId).find((p) => p.agentKey === actor.agentKey)!
    const { beginAttempt, acknowledgeRender, recentAttempts } = await import('../server/orbit/diagnostics.ts')
    const trace = beginAttempt('chatgpt', actor)
    const drafting = draftProgress(canvasId, actor, () => false, trace)
    const begin = (id: string) => {
      const item = drafting.observe('code_mode')!
      item.push('await tools.set_frame_html({frame_id:"' + id + '",html:`<main>Draft text</main>')
      return item
    }
    agentTouch(canvasId, actor, null, 'Working')
    const first = begin(frame.id)
    expect(presence().activeFrameId).toBe(frame.id)
    expect(presence().draftPreview?.svg).toContain('Draft text')
    expect(guestPresence(presence())).not.toHaveProperty('draftPreview')
    const message = messages.at(-1)
    if (message?.type !== 'presence:join' || !message.receipt) throw Error('missing preview receipt')
    acknowledgeRender({}, message.receipt, 0)
    const events = recentAttempts().find((a) => a.id === trace.id)!.events
    expect(events.at(-1)?.phase).toBe('draft-sent')
    acknowledgeRender(connectionFor(ws)!, message.receipt, 0)
    expect(events.map((e) => e.phase)).toEqual(['started', 'draft-activity', 'draft-sent', 'draft-rendered'])
    expect(JSON.stringify(events)).not.toContain('Draft text')
    expect(JSON.stringify(events)).not.toContain(frame.id)
    first.push('x'.repeat(50000))
    expect(presence().draftPreview?.svg).toContain('Draft text')
    expect(store.getFrame(frame.id)?.html).toBe('')
    first.dispose()
    expect(presence().status).toBe('Working')
    expect(presence().activeFrameId).toBeNull()
    expect(presence().draftPreview).toBeUndefined()
    const edit = begin(existing.id)
    expect(presence().draftPreview).toBeUndefined()
    expect(existing.html).toBe('<main>Saved</main>')
    edit.dispose()
    const stale = begin(frame.id)
    const current = begin(frame.id)
    stale.dispose()
    agentTouch(canvasId, actor, frame.id, 'Updating')
    expect(presence().draftPreview).toBeDefined()
    broadcastAction(canvasId, {
      type: 'frame:updated',
      frame: { ...frame, html: '<main>Saved by another editor</main>' },
      actor,
    })
    expect(presence().draftPreview).toBeUndefined()
    agentTouch(canvasId, actor, null, 'Reviewing')
    current.dispose()
    expect(presence().status).toBe('Reviewing')
    expect(presence().activeFrameId).toBeNull()
    begin(frame.id).dispose()
    expect(presence().draftPreview).toBeUndefined()
  } finally {
    ws.close()
    actions.wire(
      () => {},
      () => {},
    )
  }
})
