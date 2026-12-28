import { afterAll, expect, it, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import { migratedPglite } from './support/pgliteSnapshot.ts'
import { canvases, orbitSessions } from '../server/db/schema.ts'
import { runSession } from '../packages/orbit/index.ts'
import type { AgentTask, TaskFeedback } from '../shared/types.ts'

const pg = await migratedPglite()
const db = drizzle(pg)
const feedback = vi.fn(async () => [])
vi.mock('../server/db/index.ts', () => ({ db }))
vi.mock('../server/actions.ts', () => ({ feedback }))
vi.mock('../server/store.ts', () => ({ store: { getCanvas: () => ({ workspaceId: 'organization' }) } }))
const { conversation } = await import('../server/resident/conversation.ts')
afterAll(() => pg.close())

it('adds a routing key to older snapshots without losing the conversation', async () => {
  const legacy = { version: 1, exchanges: [{ prompt: 'Color?', reply: 'Blue.' }] }
  const save = vi.fn()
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
    exchanges: [...legacy.exchanges, { prompt: 'Why?', reply: 'Contrast.' }],
  })
})

it('resumes an accepted exchange from the database, independent of the task log', async () => {
  const canvasId = 'one'
  await db.insert(canvases).values({ id: canvasId, name: 'Canvas', createdAt: 1, updatedAt: 1 })
  const card: AgentTask = {
    id: 'task',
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
    tasks: [{ ...card, status: 'Rewritten log', endedAt: 5, reply: 'Wrong' }],
  }
  const resume = async (session: ReturnType<typeof conversation>) =>
    runSession({
      session,
      prompt: reply.text,
      model: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Contrast.' }] }),
    })
  const next = await resume(conversation(follow))
  expect(first.history.cacheKey).toBeTruthy()
  expect(next.history.cacheKey).toBe(first.history.cacheKey)
  expect(next.history.messages.slice(0, 2)).toEqual([
    { role: 'user', content: 'Which color?' },
    { role: 'assistant', content: [{ type: 'text', text: 'Blue.' }] },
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
  ]) {
    const isolated = await resume(conversation({ ...follow, ...scope }))
    expect(isolated.history.messages).toHaveLength(2)
    expect(isolated.history.cacheKey).not.toBe(first.history.cacheKey)
  }
  expect(feedback).not.toHaveBeenCalled()
  await db.delete(canvases).where(eq(canvases.id, canvasId))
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
