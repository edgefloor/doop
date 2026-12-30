import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import { migratedPglite } from './support/pgliteSnapshot.ts'
import { canvases, orbitSessions } from '../server/db/schema.ts'
import { openTranscript, runSession } from '../packages/orbit/index.ts'
import type { AgentTask, TaskFeedback } from '../shared/types.ts'

const pg = await migratedPglite()
const db = drizzle(pg)
const feedback = vi.fn(async (): Promise<TaskFeedback[]> => [])
const getCanvas = vi.fn(() => ({ workspaceId: 'organization' }))
vi.mock('../server/db/index.ts', () => ({ db }))
vi.mock('../server/actions.ts', () => ({ feedback }))
vi.mock('../server/store.ts', () => ({ store: { getCanvas } }))
const { conversation } = await import('../server/resident/conversation.ts')
afterEach(async () => {
  feedback.mockReset()
  getCanvas.mockReset()
  await db.delete(canvases)
})
afterAll(() => pg.close())

it('adds a routing key to older snapshots without losing the conversation', async () => {
  const exchange = { prompt: 'Color?', reply: 'Blue.' }
  const legacy = { version: 1, exchanges: [{ ...exchange, attachments: ['private'] }] }
  const save = vi.fn()
  const transcript = await openTranscript({ prompt: 'Why?', store: { load: async () => JSON.stringify(legacy), save } })
  expect(transcript.exchanges).toEqual([exchange])
  const result = await runSession({
    session: { prompt: 'Why?', store: { load: async () => JSON.stringify(legacy), save } },
    prompt: 'Why?',
    model: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Contrast.' }] }),
  })
  expect(result.history.messages[0]).toEqual({ role: 'user', content: 'Color?' })
  await result.commit(result.text)
  expect(result.history.cacheKey).toBeTruthy()
  expect(JSON.parse(save.mock.calls[0]![0])).toEqual({
    version: 1,
    cacheKey: result.history.cacheKey,
    exchanges: [exchange, { prompt: 'Why?', reply: 'Contrast.' }],
  })
})

async function fixture(canvasId: string) {
  await db.insert(canvases).values({ id: canvasId, name: 'Canvas', createdAt: 1, updatedAt: 1 })
  const card: AgentTask = {
    id: 'task-' + canvasId,
    agentName: 'Orbit',
    status: 'Which color?',
    queuedByUserId: 'alice',
    color: 'blue',
    startedAt: 1,
  }
  const thread = {
    canvasId,
    requesterId: 'alice',
    agent: 'Orbit',
    provider: 'openai-key',
    cards: [card],
    claimed: [],
    tasks: [],
    commentCount: 0,
  }
  const reply: TaskFeedback = {
    id: 'follow',
    taskId: card.id,
    canvasId,
    agentName: 'Orbit',
    from: 'Alice',
    fromUserId: 'alice',
    at: 10,
    text: 'Why?',
  }
  const follow = {
    ...thread,
    cards: [],
    claimed: [reply],
    tasks: [{ ...card, endedAt: 5, reply: 'Blue.' }],
  }
  return { card, thread, reply, follow }
}

function resume(session: ReturnType<typeof conversation>) {
  return runSession({
    session,
    prompt: 'About the original task: Why?',
    promptWithHistory: 'Why?',
    model: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Contrast.' }] }),
  })
}

it('resumes an accepted exchange from the database, independent of the task log', async () => {
  const canvasId = 'one'
  const { card, thread, follow } = await fixture(canvasId)
  follow.tasks = [{ ...card, status: 'Rewritten log', endedAt: 5, reply: 'Wrong' }]
  const first = await runSession({
    session: conversation(thread),
    prompt: 'Which color? Private context',
    tools: [{ name: 'read_file', input_schema: { type: 'object' } }],
    execute: async () => ({ content: 'private contents' }),
    model: async ({ turn }) =>
      turn === 1
        ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'file', name: 'read_file', input: {} }] }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'unaccepted draft' }] },
  })
  expect(await db.select().from(orbitSessions)).toEqual([])
  await first.commit('Blue.')
  const [saved] = await db.select().from(orbitSessions)
  expect(saved?.snapshot).not.toMatch(/private|draft|read_file/i)
  const next = await resume(conversation(follow))
  expect(first.history.cacheKey).toBeTruthy()
  expect(next.history.cacheKey).toBe(first.history.cacheKey)
  expect(next.history.messages.slice(0, 3)).toEqual([
    { role: 'user', content: 'Which color?' },
    { role: 'assistant', content: [{ type: 'text', text: 'Blue.' }] },
    { role: 'user', content: 'Why?' },
  ])
  await next.commit(next.text)
  expect((await resume(conversation({ ...follow, tasks: [] }))).history.messages).toHaveLength(6)
  expect(feedback).not.toHaveBeenCalled()
  for (const scope of [
    { provider: 'different' },
    { agent: 'other' },
    { canvasId: 'other' },
    { requesterId: 'bob' },
    { commentCount: 1 },
    { cards: [card] },
    { tasks: [{ ...card, queuedBy: 'Automation · Nightly', endedAt: 5, reply: 'Skip' }] },
  ]) {
    const isolated = await resume(conversation({ ...follow, ...scope }))
    expect(isolated.history.messages).toHaveLength(2)
    expect(isolated.history.messages[0]?.content).toBe('About the original task: Why?')
    await isolated.commit(isolated.text)
    expect(isolated.history.cacheKey).not.toBe(first.history.cacheKey)
  }
  getCanvas.mockReturnValueOnce({ workspaceId: 'other' })
  const moved = await resume(conversation(follow))
  expect(moved.history.messages).toHaveLength(2)
  expect(feedback).not.toHaveBeenCalled()
  expect((await resume(conversation(follow))).history.cacheKey).toBe(first.history.cacheKey)
  await db.delete(canvases).where(eq(canvases.id, canvasId))
  expect(await db.select().from(orbitSessions)).toEqual([])
})

it('imports only eligible public replies in order and resumes them without the task log', async () => {
  const { follow, reply } = await fixture('legacy')
  const earlier = { ...reply, id: 'one', at: 6, text: 'Where?', reply: 'In the header.', completedAt: 7 }
  feedback.mockResolvedValueOnce([
    reply,
    { ...earlier, id: 'two', at: 8, text: 'Which part?', reply: 'The title.', completedAt: 9 },
    { ...earlier, claimedBy: 'Reviewer' },
    { ...earlier, claimedByResident: false },
    { ...earlier, runner: { provider: 'anthropic-key' } },
    { ...earlier, agentName: 'Copywriter' },
    { ...earlier, canvasId: 'other' },
    { ...earlier, fromUserId: 'bob' },
    { ...earlier, at: 20 },
    { ...earlier, completedAt: undefined },
    { ...earlier, failedAt: 8 },
    earlier,
  ])
  const seeded = await resume(conversation(follow))
  expect(seeded.history.messages.map((m) => m.content)).toEqual([
    'Which color?',
    [{ type: 'text', text: 'Blue.' }],
    'Where?',
    [{ type: 'text', text: 'In the header.' }],
    'Which part?',
    [{ type: 'text', text: 'The title.' }],
    'Why?',
    [{ type: 'text', text: 'Contrast.' }],
  ])
  await seeded.commit(seeded.text)
  const next = await resume(conversation({ ...follow, tasks: [] }))
  expect(next.history.messages.slice(0, -2)).toEqual(seeded.history.messages)
  expect(next.history.cacheKey).toBe(seeded.history.cacheKey)
  expect(feedback).toHaveBeenCalledTimes(1)
})

it('keeps the task fallback until an accepted opening exchange is available', async () => {
  const { card, follow } = await fixture('fallback')
  for (const tasks of [
    [],
    [{ ...card, endedAt: 5 }],
    [{ ...card, endedAt: 5, reply: 'Blue.', runner: { provider: 'anthropic-key' as const } }],
  ]) {
    const result = await resume(conversation({ ...follow, tasks }))
    expect(result.history.messages[0]?.content).toBe('About the original task: Why?')
    await result.commit(result.text)
    expect(await db.select().from(orbitSessions)).toEqual([])
  }
  const empty = await resume({
    prompt: 'Why?',
    store: { load: async () => JSON.stringify({ version: 1, exchanges: [] }), save: vi.fn() },
  })
  expect(empty.history.messages[0]?.content).toBe('About the original task: Why?')
})

it('does not save if the canvas changes workspace before commit', async () => {
  const { thread } = await fixture('moved')
  const result = await resume(conversation(thread))
  getCanvas.mockReturnValueOnce({ workspaceId: 'elsewhere' })
  await result.commit(result.text)
  expect(await db.select().from(orbitSessions)).toEqual([])
})

it('bounds accepted history and ignores aborted or refused answers', async () => {
  let snapshot: string | undefined
  const store = {
    async load() {
      return snapshot
    },
    async save(value: string) {
      snapshot = value
    },
  }
  for (let i = 0; i < 7; i++) {
    const run = await runSession({
      session: { store, prompt: 'Request ' + i },
      prompt: 'private context',
      model: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Answer ' + i }] }),
    })
    await run.commit(run.text)
  }
  const saved = snapshot
  const refused = await runSession({
    session: { store, prompt: 'refused' },
    prompt: 'next',
    model: async ({ messages }) => {
      expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
        'Request 0',
        'Request 1',
        'Request 2',
        'Request 3',
        'Request 4',
        'Request 5',
        'Request 6',
        'next',
      ])
      return { stop_reason: 'refusal', content: [] }
    },
  })
  await refused.commit('no')
  const stopped = await runSession({
    session: { store, prompt: 'stopped' },
    prompt: 'stop',
    signal: AbortSignal.abort(),
    model: async () => {
      throw new Error('unexpected model turn')
    },
  })
  await stopped.commit('incomplete')
  expect(snapshot).toBe(saved)
})

it('retains short corrections and drops only whole exchanges when the byte budget fills', async () => {
  const thread = Array.from({ length: 12 }, (_, i) => ({ prompt: 'Request ' + i, reply: 'Reply ' + i }))
  const store = { load: async () => JSON.stringify({ version: 1, exchanges: thread }), save: vi.fn() }
  const session = { store, prompt: 'current' }
  const result = await resume(session)
  expect(result.history.messages[2]?.content).toBe('Request 1')
  thread[7]!.reply = '字'.repeat(24000)
  const bounded = await resume(session)
  expect(bounded.history.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
    'Request 0',
    'Request 8',
    'Request 9',
    'Request 10',
    'Request 11',
    'Why?',
  ])
})

it('retains older public corrections without persisting private tool summaries', async () => {
  const exchanges = Array.from({ length: 15 }, (_, i) => ({ prompt: 'Correction ' + i, reply: 'x'.repeat(6500) }))
  let snapshot = JSON.stringify({ version: 1, exchanges })
  const result = await runSession({
    prompt: 'Only for this turn',
    session: {
      prompt: 'Final request',
      store: {
        load: async () => snapshot,
        save: async (s) => {
          snapshot = s
        },
      },
    },
    compact: async () => 'private tools',
    model: async ({ messages }) => {
      expect(messages[0]?.content).toContain('Correction 1')
      expect(messages.at(-1)?.content).toBe('Only for this turn')
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }
    },
  })
  result.history.summary = 'private tools'
  await result.commit('Done')
  expect(JSON.parse(snapshot).earlier).toContain('Correction 1')
  expect(snapshot).not.toContain('private tools')
  expect(snapshot).not.toContain('Only for this turn')
})
