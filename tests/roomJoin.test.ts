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

it('shows only temporary loading text, before creation and on the next reserved frame', async () => {
  const { canvasId, join, ws, messages } = visitor()
  const actor = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'draft-artist' })
  const { draftProgress } = await import('../server/resident/progress.ts')
  const { guestPresence } = await import('../server/realtime/broadcast.ts')
  actions.wire(broadcastAction, agentTouch)
  try {
    await join()
    const presence = () => agentsInRoom(canvasId).find((p) => p.agentKey === actor.agentKey)!
    const { beginAttempt, recentAttempts } = await import('../server/orbit/diagnostics.ts')
    const trace = beginAttempt('chatgpt', actor)
    const drafting = draftProgress(canvasId, actor, () => false, trace)
    function begin(source: string) {
      const item = drafting.observe('code_mode')!
      item.push(source)
      return item
    }
    agentTouch(canvasId, actor, null, 'Working')
    const helper = 'store("helper", `<svg>Private'
    const first = begin(helper)
    expect(presence().upcomingFrames).toBeUndefined()
    expect(presence().status).toBe('Working')
    expect(store.getCanvas(canvasId)?.frames).toHaveLength(0)
    expect(guestPresence(presence())).not.toHaveProperty('upcomingFrames')
    first.dispose()
    expect(presence().upcomingFrames).toBeUndefined()
    expect(presence().status).toBe('Working')
    const partial = begin('await tools.create_frame({width:402,height:8')
    expect(presence().upcomingFrames).toBeUndefined()
    partial.push('74,html:`<style>Private')
    expect(presence().upcomingFrames).toMatchObject([{ width: 402, height: 874 }])
    expect(guestPresence(presence())).not.toHaveProperty('upcomingFrames')
    partial.dispose()
    for (const source of [
      'const css = `body { color: red }',
      'await tools.create_frame({width:402,height:874,x:position,y:120})',
      'await tools.create_frame({width:size,height:874})',
      'await tools.create_frame(config)',
      'await tools.create_frame({html:"",width:402,height:8',
      'await tools.create_frame({...config,width:402,height:874,html:""})',
    ]) {
      const item = begin(source)
      expect(presence().upcomingFrames).toBeUndefined()
      item.dispose()
    }
    const existing = actions.createFrame(canvasId, { name: 'Existing', html: '<main>Saved</main>' }, actor)!
    agentTouch(canvasId, actor, null, 'Working')
    const unplaced = begin(helper)
    expect(presence().upcomingFrames).toBeUndefined()
    unplaced.dispose()
    const edit = begin('await tools.edit_frame_html({frame_id:"' + existing.id + '",new_str:"<p>Private')
    expect(presence().upcomingFrames).toBeUndefined()
    expect(existing.html).toBe('<main>Saved</main>')
    edit.dispose()
    const creating = begin('await tools.create_frame({width:402,height:874,html:`<header>Private')
    expect(presence().upcomingFrames).toMatchObject([{ label: 'Creating a screen…', width: 402, height: 874 }])
    const frame = actions.createFrame(canvasId, { name: 'Draft', html: '' }, actor)!
    creating.dispose()
    const other = actions.createFrame(canvasId, { name: 'Next', html: '' }, actor)!
    agentTouch(canvasId, actor, null, 'Working')
    const stale = begin(helper)
    expect(presence().status).toBe('Working')
    expect(presence().loadingFrame).toEqual({ frameId: frame.id, label: 'Drawing illustrations…' })
    expect(presence().activeFrameId).toBeNull()
    const current = begin('await tools.set_frame_html({frame_id:"' + other.id + '",html:`<main>Private')
    stale.dispose()
    expect(presence().activeFrameId).toBe(other.id)
    expect(presence().loadingFrame).toEqual({ frameId: other.id, label: 'Designing “Next”…' })
    expect(store.getFrame(other.id)?.html).toBe('')
    broadcastAction(canvasId, {
      type: 'frame:updated',
      frame: { ...other, html: '<main>Saved by another editor</main>' },
      actor,
    })
    expect(presence().loadingFrame).toBeUndefined()
    agentTouch(canvasId, actor, null, 'Reviewing')
    current.dispose()
    expect(presence().status).toBe('Reviewing')
    expect(presence().activeFrameId).toBeNull()
    expect(presence().draftFrameIds).toEqual([frame.id])
    const events = recentAttempts().find((a) => a.id === trace.id)!.events
    expect(events.some((e) => e.phase === 'draft-activity')).toBe(true)
    expect(JSON.stringify([events, messages])).not.toContain('Private')
  } finally {
    ws.close()
    actions.wire(
      () => {},
      () => {},
    )
  }
})

it('replaces only the matching proposed box as creations commit and releases the rest on cancellation', async () => {
  const { canvasId, join, ws, messages } = visitor()
  const actor = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'batch-artist' })
  const { draftProgress } = await import('../server/resident/progress.ts')
  actions.wire(broadcastAction, agentTouch)
  try {
    await join()
    const progress = draftProgress(canvasId, actor, () => false)
    const presence = () => agentsInRoom(canvasId).find((p) => p.agentKey === actor.agentKey)!
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    const input = progress.observe('code_mode')!
    input.push(
      'for (const name of ["One","Two","Three"]) { const {id} = await tools.create_frame({name,width:402,height:874,html:""})',
    )
    const initial = presence().upcomingFrames!
    expect(initial[0]?.label).toBe('Creating a screen…')
    clock.mockReturnValue(Date.now() + 900)
    input.push('} const html = "<main>Private</main>"; await tools.')
    const boxes = presence().upcomingFrames!
    expect(boxes).toEqual(initial)
    clock.mockRestore()
    expect(boxes.map((b) => [b.x, b.y])).toEqual([
      [120, 120],
      [602, 120],
      [1084, 120],
    ])
    expect(store.getCanvas(canvasId)?.frames).toHaveLength(0)
    expect(presence().activeFrameId).toBeNull()
    const second = actions.createFrame(
      canvasId,
      { name: 'Two', x: 602, y: 120, width: 402, height: 874, html: '' },
      actor,
    )!
    const creation = messages.findIndex((m) => m.type === 'frame:created' && m.frame.id === second.id)
    expect(creation).toBeGreaterThan(0)
    const reservation = messages
      .slice(0, creation)
      .reverse()
      .find((m) => m.type === 'presence:join')
    expect(reservation).toMatchObject({ presence: { draftFrameIds: [second.id], upcomingFrames: boxes } })
    expect(presence().draftFrameIds).toEqual([second.id])
    expect(presence().upcomingFrames).toEqual([boxes[0], boxes[2]])
    const first = actions.createFrame(
      canvasId,
      { name: 'One', x: 120, y: 120, width: 402, height: 874, html: '<main>Ready</main>' },
      actor,
    )!
    expect(presence().upcomingFrames).toEqual([boxes[2]])
    input.dispose()
    expect(presence().upcomingFrames).toBeUndefined()
    expect(presence().draftFrameIds).toEqual([second.id])
    expect(presence().activeFrameId).toBe(first.id)
    expect(store.getCanvas(canvasId)?.frames).toHaveLength(2)
  } finally {
    ws.close()
    actions.wire(
      () => {},
      () => {},
    )
  }
})

it('advances the active loading label on a direct write without changing other queues', async () => {
  const { canvasId, join, ws } = visitor()
  const actor = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'batch-artist' })
  const other = actions.resolveActor({ name: 'Other', kind: 'agent', agentKey: 'other-artist' })
  const { draftProgress } = await import('../server/resident/progress.ts')
  actions.wire(broadcastAction, agentTouch)
  try {
    await join()
    const progress = draftProgress(canvasId, actor, () => false)
    const presence = () => agentsInRoom(canvasId).find((p) => p.agentKey === actor.agentKey)!
    const input = progress.observe('code_mode')!
    input.push('await tools.create_frame({width:200,height:300});await tools.')
    expect(presence().upcomingFrames).toMatchObject([{ width: 200 }])
    input.complete?.(
      'await tools.create_frame({width:200,height:300});await tools.create_frame({width:400,height:300})',
    )
    expect(presence().upcomingFrames?.map((f) => f.label)).toEqual(['Creating a screen…', 'Queued'])
    const args = { name: 'New', width: 200, height: 300, html: '<main>Ready</main>' }
    actions.createFrame(canvasId, args, other)
    expect(presence().upcomingFrames).toHaveLength(2)
    actions.createFrame(canvasId, { ...args, x: 120, y: 120 }, actor)
    expect(presence().upcomingFrames).toMatchObject([{ x: 400, width: 400, label: 'Creating a screen…' }])
    actions.createFrame(canvasId, { ...args, width: 400 }, actor)
    expect(presence().upcomingFrames).toBeUndefined()
    input.dispose()
  } finally {
    ws.close()
    actions.wire(
      () => {},
      () => {},
    )
  }
})

it('keeps narration across quick calls, overlapping operations and late settlements', async () => {
  const { canvasId, join, ws } = visitor()
  const actor = actions.resolveActor({ name: 'Artist', kind: 'agent', agentKey: 'operations' })
  const status = () => agentsInRoom(canvasId).find((p) => p.agentKey === actor.agentKey)?.status
  const start = (operation: string) => agentTouch(canvasId, actor, undefined, operation, undefined, { operation })
  const finish = (settled: string) => agentTouch(canvasId, actor, undefined, undefined, undefined, { settled })
  try {
    await join()
    vi.useFakeTimers()
    agentTouch(canvasId, actor, null, 'Designing checkout')
    start('tokens')
    vi.advanceTimersByTime(700)
    expect(status()).toBe('Designing checkout')
    finish('tokens')
    vi.advanceTimersByTime(1200)
    expect(status()).toBe('Designing checkout')
    start('reading')
    vi.advanceTimersByTime(1200)
    expect(status()).toBe('reading')
    start('inspecting')
    finish('reading')
    vi.advanceTimersByTime(1200)
    expect(status()).toBe('inspecting')
    finish('inspecting')
    expect(status()).toBe('Designing checkout')
    start('upload')
    agentTouch(canvasId, actor, undefined, 'Checking totals')
    vi.advanceTimersByTime(1200)
    finish('upload')
    expect(status()).toBe('Checking totals')
    start('cleanup')
    agentTouch(canvasId, actor, null, null)
    vi.advanceTimersByTime(1200)
    finish('cleanup')
    expect(status()).toBeUndefined()
  } finally {
    vi.useRealTimers()
    ws.close()
  }
})
