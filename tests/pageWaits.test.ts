// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Command } from '../src/lib/history/entries'
import type { ClientMessage, Frame, ServerMessage, WireCanvas } from '../shared/types'

/* What the editor asks the room for, and what it waits on, as pages come and
   go: a waiter follows a frame to the page it moves to, the pages shown
   outside the editor's page stay wanted (and in the room's memory) while they
   are up, and a server from before page loading sends every page whole. */

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

/** the room's socket, played by the test */
const room = vi.hoisted(() => ({
  sent: [] as unknown[],
  socket: null as null | { onmessage?: (e: { data: string }) => void; onclose?: (e: { code: number }) => void },
}))
vi.stubGlobal(
  'WebSocket',
  class {
    static OPEN = 1
    readyState = 0
    onopen?: () => void
    constructor() {
      room.socket = this as never
      queueMicrotask(() => {
        this.readyState = 1
        this.onopen?.()
      })
    }
    send(data: string) {
      room.sent.push(JSON.parse(data))
    }
    close() {
      this.readyState = 3
    }
  },
)

const { useStore } = await import('../src/lib/store')
const { openEditorSession } = await import('../src/lib/editorSession')
const { connect, disconnect, loadFramePages, showFrames } = await import('../src/lib/ws')
const { api, ApiError } = await import('../src/lib/api')
const { apply } = await import('../src/lib/history/replay')
const { push } = await import('../src/lib/history/push')
const { undo: undoStep } = await import('../src/lib/history')

const frame = (id: string, pageId: string, html = `<p>${id}</p>`): Frame => ({
  id,
  canvasId: 'c',
  pageId,
  name: id,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  html,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
})
const pages = ['first', 'second', 'third'].map((id) => ({ id, name: id }))
const home = frame('home', 'first')
const card = frame('card', 'second')

function wire(frames: Frame[], loaded: readonly string[]): WireCanvas {
  return {
    id: 'c',
    name: 'Canvas',
    pages,
    frames: frames.map(({ html, ...meta }) => (loaded.includes(meta.pageId!) ? { ...meta, html } : meta)),
    createdAt: 1,
    updatedAt: 1,
  }
}

function deliver(message: ServerMessage) {
  room.socket?.onmessage?.({ data: JSON.stringify(message) })
}

function init(canvas: WireCanvas, loadedPageIds?: string[]) {
  deliver({
    type: 'init',
    canvas,
    ...(loadedPageIds ? { loadedPageIds } : {}),
    presences: [],
    activity: [],
    tasks: [],
    feedback: [],
    comments: [],
    decisions: [],
    proposals: [],
    selfColor: '#000',
    serverBuild: 'dev',
  } as ServerMessage)
}

const sent = <T extends ClientMessage['type']>(type: T) =>
  (room.sent as ClientMessage[]).filter(
    (message): message is Extract<ClientMessage, { type: T }> => message.type === type,
  )

async function join(frames: Frame[], loaded: string[]) {
  connect('c')
  await vi.waitFor(() => expect(sent('join').length).toBeGreaterThan(0))
  init(wire(frames, loaded), loaded)
}

beforeEach(() => {
  room.sent.length = 0
  useStore.getState().setCanvas(null)
})
afterEach(() => {
  disconnect()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('spreads room retries, backs off through failed joins and resets after init', async () => {
  await join([home], ['first'])
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
  async function retry(after: number) {
    const before = room.socket
    before!.onclose!({ code: 1006 })
    await vi.advanceTimersByTimeAsync(after - 1)
    expect(room.socket).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(room.socket).not.toBe(before)
  }
  for (const ms of [900, 1800, 3600, 7200, 14_400, 15_000, 15_000]) await retry(ms)
  init(wire([home], ['first']), ['first'])
  random.mockReturnValue(0)
  await retry(600)
  const last = room.socket
  last!.onclose!({ code: 1006 })
  disconnect()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(room.socket).toBe(last)
})

it('requests the remembered page on join and opens it without a second load', async () => {
  const visit = openEditorSession('c', 'alice')
  visit.views.save('second', { x: -40, y: 12, zoom: 2 }, { width: 900, height: 600 })
  visit.dispose()
  const reopened = openEditorSession('c', 'alice')
  try {
    await join([home, card], ['second'])
    expect(sent('join')[0]?.pageId).toBe('second')
    expect(useStore.getState().activePageId).toBe('second')
    expect(sent('page:load')).toEqual([])
  } finally {
    reopened.dispose()
  }
})

it('takes a full init from a server from before page loading as every page loaded', async () => {
  /* this tab had the second page stale when the room went away */
  useStore.getState().setCanvas(wire([home, card], ['first']), ['first'])
  expect(useStore.getState().stalePages).toEqual({ second: true, third: true })
  connect('c')
  await vi.waitFor(() => expect(sent('join').length).toBe(1))
  /* the older server sends every frame whole and no loadedPageIds */
  init(wire([home, card], ['first', 'second', 'third']))
  expect(useStore.getState().stalePages).toEqual({})
  expect(useStore.getState().canvas!.frames.find((f) => f.id === 'card')!.html).toBe('<p>card</p>')
})

it('waits for the page a frame moves to while it is waited on, and gives up when it is deleted', async () => {
  await join([home, card], ['first'])
  let done = false
  const waiting = loadFramePages(['card']).then(() => (done = true))
  expect(sent('page:load').map((m) => m.pageId)).toEqual(['second'])

  /* another editor moves the frame to the third page, which this browser has not read either */
  const { html: _html, ...moved } = { ...card, pageId: 'third', updatedAt: 2 }
  deliver({ type: 'frame:updated', frame: moved, actor: { name: 'Bob', kind: 'user', color: '#00f' } })
  await vi.waitFor(() => expect(sent('page:load').map((m) => m.pageId)).toContain('third'))
  await Promise.resolve()
  expect(done).toBe(false)

  deliver({ type: 'page:frames', pageId: 'third', frames: [{ ...card, pageId: 'third', updatedAt: 2 }] })
  await waiting
  expect(useStore.getState().canvas!.frames.find((f) => f.id === 'card')!.html).toBe('<p>card</p>')

  /* a frame deleted while waited on ends the wait */
  useStore.getState().setPageStale('third')
  const gone = loadFramePages(['card'])
  deliver({
    type: 'frame:deleted',
    frameId: 'card',
    actor: { name: 'Bob', kind: 'user', color: '#00f' },
  } as ServerMessage)
  await expect(gone).rejects.toThrow(/deleted/)
})

it('keeps a page shown outside the editor wanted and in the room while it is up, through failed reads', async () => {
  vi.useFakeTimers()
  await join([home, card], ['first'])
  const hide = showFrames(['card'])
  expect(sent('pages:shown').at(-1)?.pageIds).toEqual(['first', 'second'])
  expect(sent('page:load').map((m) => m.pageId)).toEqual(['second'])

  /* the page's storage is away for longer than a one-off wait would last */
  await vi.advanceTimersByTimeAsync(60_000)
  deliver({ type: 'page:failed', pageId: 'second' })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(sent('page:load').map((m) => m.pageId)).toEqual(['second', 'second'])

  hide()
  expect(sent('pages:shown').at(-1)?.pageIds).toEqual(['first'])
})

it('pins every shown page and never reads back a page dropped while nothing shows it', async () => {
  await join([home, card], ['first'])
  /* a prototype moves from the editor's page to a screen on the second page */
  const hide = showFrames(['card'])
  deliver({ type: 'page:frames', pageId: 'second', frames: [card] })
  expect(sent('pages:shown').at(-1)?.pageIds).toEqual(['first', 'second'])
  const loads = sent('page:load').length
  const announcements = sent('pages:shown').length

  /* the screen leaves; the room lets the second page go: it stays unread here */
  hide()
  expect(sent('pages:shown').at(-1)?.pageIds).toEqual(['first'])
  deliver({ type: 'page:dropped', pageId: 'second' })
  await Promise.resolve()
  expect(useStore.getState().stalePages.second).toBeTruthy()
  expect(sent('page:load')).toHaveLength(loads)
  expect(sent('pages:shown')).toHaveLength(announcements + 1)
})

// The single guarded update left by a version restore on the second page.
const previous = '<p>Before restore</p>'
const peer = { name: 'Bob', kind: 'user' as const, color: '#00f', clientId: 'peer' }
const restored = { ...card, updatedAt: 50 }
const changed = { ...card, updatedAt: 60, updatedBy: peer.name, html: '<p>Peer edit</p>' }

async function restoredCard(): Promise<Command<'transfer'>> {
  const session = openEditorSession('c')
  onTestFinished(() => session.dispose())
  await join([home, restored], ['first', 'second'])
  return {
    type: 'transfer',
    canvasId: 'c',
    guarded: true,
    entries: [
      {
        type: 'update',
        frameId: card.id,
        version: restored.updatedAt,
        at: Date.now(),
        before: { html: previous },
        after: { html: restored.html },
      },
    ],
  }
}

it.each(['room update', 'page snapshot'])('protects a peer edit during off-page Undo from a %s', async (source) => {
  const step = await restoredCard()
  deliver({ type: 'page:dropped', pageId: 'second' })
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...restored, updatedAt: 70 })
  const seen = new Set<string | undefined>()
  onTestFinished(useStore.subscribe((s) => seen.add(s.canvas?.frames.find((f) => f.id === card.id)?.html)))
  const undo = apply(step, 'undo')
  expect(sent('page:load').at(-1)?.pageId).toBe('second')
  if (source === 'room update') {
    const { html: _html, ...meta } = changed
    deliver({ type: 'frame:updated', frame: meta, actor: peer })
  }
  deliver({ type: 'page:frames', pageId: 'second', frames: [changed] })
  await expect(undo).rejects.toThrow('Changed since')
  await expect(apply(step, 'undo')).rejects.toThrow('Changed since')
  expect(seen).not.toContain(previous)
  expect(write).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject(changed)
})

it('still undoes an off-page restore after this browser’s own later save', async () => {
  const step = await restoredCard()
  const moved = { ...restored, x: 100, updatedAt: 55 }
  useStore.getState().upsertFrame(moved)
  deliver({ type: 'page:dropped', pageId: 'second' })
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...moved, html: previous, updatedAt: 56 })
  const undo = apply(step, 'undo')
  deliver({ type: 'page:frames', pageId: 'second', frames: [moved] })
  await undo
  expect(write).toHaveBeenCalledWith(card.id, { html: previous }, 55)
})

it.each(['deleted', 'edited'])('keeps a frame %s by a peer ahead of a delayed Undo conflict', async (action) => {
  const step = await restoredCard()
  const latest = { ...changed, updatedAt: 70, html: '<p>Later edit</p>' }
  const write = vi.spyOn(api, 'updateFrame').mockImplementationOnce(async () => {
    if (action === 'deleted') deliver({ type: 'frame:deleted', frameId: card.id, actor: peer })
    else deliver({ type: 'frame:updated', frame: latest, actor: peer })
    throw new ApiError(409, JSON.stringify({ frame: changed }))
  })
  await expect(apply(step, 'undo')).rejects.toThrow('409')
  expect(write).toHaveBeenCalledWith(card.id, { html: previous }, 50)
  const current = useStore.getState().canvas?.frames.find((f) => f.id === card.id)
  if (action === 'deleted') expect(current).toBeUndefined()
  else expect(current).toMatchObject(latest)
})

async function timeOutRestoreUndo() {
  push(await restoredCard())
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  deliver({ type: 'page:dropped', pageId: 'second' })
  const waiting = undoStep()
  await vi.advanceTimersByTimeAsync(30_000)
  await waiting
  expect(sent('page:load').at(-1)?.pageId).toBe('second')
  expect(useStore.getState().notice?.text).toBe('The page did not load.')
}

it('protects a snapshot-only peer save on repeated Undo after a page timeout', async () => {
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...restored, updatedAt: 70 })
  await timeOutRestoreUndo()
  deliver({ type: 'page:frames', pageId: 'second', frames: [changed] })
  await undoStep()
  await undoStep()
  expect(write).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject(changed)
})

function sameBrowserUpdate(frame: Frame) {
  const { clientId, name } = sent('join')[0]!
  deliver({ type: 'frame:updated', frame, actor: { kind: 'user', name, clientId, color: '#000' } })
}

async function confirmMove(frame: Frame) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(frame))
  await api.updateFrame(card.id, { x: frame.x })
}

it.each(['before', 'during'])('allows our confirmed move %s an Undo retry after a page timeout', async (when) => {
  const moved = { ...restored, x: 150, updatedAt: 55 }
  await timeOutRestoreUndo()
  const retry = when === 'during' ? undoStep() : undefined
  await vi.advanceTimersByTimeAsync(0)
  sameBrowserUpdate(moved)
  await confirmMove(moved)
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...moved, html: previous, updatedAt: 56 })
  deliver({ type: 'page:frames', pageId: 'second', frames: [moved] })
  await (retry ?? undoStep())
  expect(write).toHaveBeenCalledExactlyOnceWith(card.id, { html: previous }, 55)
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject({ html: previous, x: 150 })
})

it('protects another tab’s HTML while Undo waits for the page', async () => {
  const step = await restoredCard()
  deliver({ type: 'page:dropped', pageId: 'second' })
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...restored, updatedAt: 70 })
  const waiting = apply(step, 'undo')
  sameBrowserUpdate(changed)
  deliver({ type: 'page:frames', pageId: 'second', frames: [changed] })
  await expect(waiting).rejects.toThrow('Changed since')
  await expect(apply(step, 'undo')).rejects.toThrow('Changed since')
  expect(write).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject(changed)
})

it.each(['before', 'during'])('protects another tab’s edit %s a retry after a page timeout', async (when) => {
  await timeOutRestoreUndo()
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...restored, updatedAt: 70 })
  if (when === 'before') sameBrowserUpdate(changed)
  const retry = undoStep()
  await vi.advanceTimersByTimeAsync(0)
  if (when === 'during') sameBrowserUpdate(changed)
  deliver({ type: 'page:frames', pageId: 'second', frames: [changed] })
  await retry
  await undoStep()
  expect(write).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject(changed)
})

it('does not take another tab’s HTML as our own when a move response includes it', async () => {
  await timeOutRestoreUndo()
  const moved = { ...changed, x: 150, updatedAt: 65 }
  sameBrowserUpdate(changed)
  await confirmMove(moved)
  sameBrowserUpdate(moved)
  const write = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...restored, updatedAt: 70 })
  deliver({ type: 'page:frames', pageId: 'second', frames: [moved] })
  await undoStep()
  expect(write).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames.find((f) => f.id === card.id)).toMatchObject(moved)
})
