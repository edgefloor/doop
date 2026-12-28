import { afterAll, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migratedPglite } from './support/pgliteSnapshot.ts'
import * as schema from '../server/db/schema.ts'
import type { Exchange } from '../packages/orbit/index.ts'
import type { AgentModel, AgentTurnRequest, AgentTurnResult } from '../server/agentModel.ts'
import { DECISION_CAPTURE_OFF } from '../shared/designDecisions.ts'

// Keep the real queue, access checks, tool dispatcher and session store. Only the model is scripted.
const pg = await migratedPglite()
const db = drizzle(pg, { schema })
vi.mock('../server/db/index.ts', () => ({ db }))
const run = vi.fn<AgentModel['run']>()
vi.mock('../server/taskRunner.ts', () => ({
  pickRunner: async (userId: string): Promise<AgentModel> => ({ provider: 'chatgpt', label: 'Fake', userId, run }),
}))

const actions = await import('../server/actions.ts')
const { _internal: chat } = await import('../server/chatCompletionsAgent.ts')
const { _internal: responses } = await import('../server/openaiAgent.ts')
const { store } = await import('../server/store.ts')
const { runCanvasWrite } = await import('../server/canvasWrites.ts')
const { settleWrites } = await import('../server/db/persist.ts')
await import('../server/resident.ts')
store.keepPerCanvas(actions.logsKeeper)
store.setInUse(() => false)
const settle = () => settleWrites((id) => store.getFrame(id))
afterAll(async () => {
  await settle()
  await pg.close()
})

const question = 'Which headline treatment works best?'
const answer = 'Keep the wide tracking.'
const reviewExchange = { prompt: question, reply: answer }
const attachment = 'Private moodboard'
const html = 'Unpublished launch date'
const closing = 'Unaccepted closing text'
const end = (text: string): AgentTurnResult => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })

async function review() {
  const { id } = store.createCanvas('Headlines', 'owner')
  const frame = store.createFrame(id, { name: attachment, html: `<p>${html}</p>` }, 'owner')!
  await settle()
  await store.setLinkAccess(id, 'edit')
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'read', name: 'get_frame_html', input: { frame_id: frame.id } }],
    })
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'finish', name: 'finish_without_changes', input: { reason: 'review', answer } },
      ],
    })
    .mockResolvedValueOnce(end(closing))
  const card = (await actions.addQueuedCard(id, question, 'Ann', undefined, [frame.id], 'ann'))!
  await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
  expect(card.failureReason).toBeUndefined()
  expect(card.reply).toBe(answer)
  expect(JSON.stringify(run.mock.calls[0]![0].messages)).toContain(attachment)
  expect(JSON.stringify(run.mock.calls[1]![0].messages.at(-1))).toContain(html)

  return { id, card, follow: followCard(id, card.id) }
}

function followCard(id: string, taskId: string) {
  return async (text: string, reply: string, userId = 'ann') => {
    run.mockClear().mockResolvedValueOnce(end(reply))
    const item = (await actions.addTaskFeedback(id, taskId, userId, text, userId))!
    await vi.waitFor(() => expect(item.completedAt ?? item.failedAt).toBeDefined(), { timeout: 5000 })
    expect(item.failureReason).toBeUndefined()
    expect(run).toHaveBeenCalledTimes(1)
    return run.mock.calls[0]![0]
  }
}

async function removeSnapshot(taskId: string) {
  const removed = await db.delete(schema.orbitSessions).where(eq(schema.orbitSessions.taskId, taskId)).returning()
  expect(removed).toHaveLength(1)
  return JSON.parse(removed[0]!.snapshot).exchanges
}

function expectThread(request: AgentTurnRequest, history: Exchange[], current: string) {
  const { messages, system } = request
  expect(messages.slice(0, -1)).toEqual(
    history.flatMap(({ prompt, reply }) => [
      { role: 'user', content: prompt },
      { role: 'assistant', content: [{ type: 'text', text: reply }] },
    ]),
  )
  expect(messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining(current) })
  const sent = JSON.stringify({ system, messages })
  const words = history.flatMap(({ prompt, reply }) => [prompt, reply])
  for (const text of [...words, current]) expect(sent.split(text).length - 1, text.slice(0, 60)).toBe(1)
  for (const privateText of [attachment, html, closing, 'tool_result']) expect(sent).not.toContain(privateText)

  const instructions = system.map((block) => block.text).join('\n\n')
  const turns = history.flatMap(({ prompt, reply }) => [
    { role: 'user', content: prompt },
    { role: 'assistant', content: reply },
  ])
  turns.push({ role: 'user', content: expect.stringContaining(current) })
  expect(chat.toMessages(instructions, messages, true)).toEqual([{ role: 'system', content: instructions }, ...turns])
  expect(responses.toInput(messages)).toMatchObject(
    turns.map(({ role, content }) => ({ role, content: [{ text: content }] })),
  )
}

it('keeps accepted exchanges ahead of fresh context across a reload and a missing snapshot', async () => {
  const { id, card, follow } = await review()
  const first = 'Keep that treatment but make the headline quieter.'
  const second = 'What about the subheading?'
  const longReply = '  Use a lighter weight. ' + 'Some more detail. '.repeat(240) + 'Beyond the chat limit.  '
  const two = 'Use the same tracking below.'
  actions.setDecisionCapture(id, false)
  const initial = await follow(first, longReply)
  const publicReply = (await actions.feedback(id))[0]!.reply!
  expect(publicReply).toEqual(longReply.trim().slice(0, 3999) + '…')
  expectThread(initial, [reviewExchange], first)
  expect(initial.messages.at(-1)?.content).toContain(DECISION_CAPTURE_OFF)

  // Force the next reply to reopen the canvas and read its tasks and feedback from Postgres.
  await settle()
  store.evictIdle(0)
  expect(store.canvasIfLoaded(id)).toBeUndefined()
  const resumed = await follow(second, two)
  const history = [reviewExchange, { prompt: first, reply: publicReply }]
  expectThread(resumed, history, second)
  expect(resumed.cacheKey).toBeTruthy()
  expect(resumed.cacheKey).toBe(initial.cacheKey)
  expect(resumed.system).toEqual(initial.system)

  history.push({ prompt: second, reply: two })
  expect(await removeSnapshot(card.id)).toEqual(history)
  actions.setDecisionCapture(id, true)
  const third = 'Which pair should I present?'
  const fallback = await follow(third, 'Present the lighter pair.')
  expectThread(fallback, history, third)
  expect(fallback.messages.at(-1)?.content).not.toContain(DECISION_CAPTURE_OFF)
})

it('refreshes only the original card’s frame metadata after a human edit and reload', async ({ onTestFinished }) => {
  const { id } = store.createCanvas('Directions', 'ann')
  const screens = ['Welcome', 'Details'].map((name) =>
    store.createFrame(id, { name, html: '<main><h1 style="font-weight:700">Hello</h1></main>' }, 'Ann')!,
  )
  const other = store.createFrame(id, { name: 'Unrelated', html: '<p>Draft</p>' }, 'Ann')!
  await settle()
  const render = vi
    .spyOn(await import('../server/previews.ts'), 'frameScreenshot')
    .mockResolvedValue(Buffer.from('image'))
  onTestFinished(() => render.mockRestore())
  const prompt = 'Keep the illustration and use the quieter type on both screens.'
  const reply = 'I lightened both headings.'
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: screens.flatMap(({ id: frame_id }) => [
        {
          type: 'tool_use' as const,
          id: 'edit-' + frame_id,
          name: 'edit_frame_html',
          input: { frame_id, old_str: 'font-weight:700', new_str: 'font-weight:400' },
        },
        { type: 'tool_use' as const, id: 'shot-' + frame_id, name: 'screenshot_frame', input: { frame_id } },
      ]),
    })
    .mockResolvedValueOnce(end(reply))
  const card = (await actions.addQueuedCard(id, prompt, 'Ann', undefined, undefined, 'ann'))!
  await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
  expect(card.failureReason).toBeUndefined()
  const follow = followCard(id, card.id)
  const first = { prompt: 'What did you keep?', reply: 'The illustration.' }
  const initial = await follow(first.prompt, first.reply)
  const frame = screens[0]!
  const original = frame.updatedAt
  expect(initial.messages.at(-1)?.content).toContain(new Date(original).toISOString())

  await runCanvasWrite(id, {
    type: 'write-frame',
    browser: true,
    frameId: frame.id,
    actor: actions.resolveActor({ name: 'Dana', kind: 'user' }),
    patch: { html: '<main><h1 style="font-weight:500">Updated by hand</h1></main>' },
  })
  expect(frame.updatedAt).toBeGreaterThan(original)
  await settle()
  store.evictIdle(0)
  expect(store.canvasIfLoaded(id)).toBeUndefined()
  const second = { prompt: 'How does the weight look now?', reply: 'It looks balanced.' }
  const resumed = await follow(second.prompt, second.reply)
  const history = [{ prompt, reply }, first]
  expectThread(resumed, history, second.prompt)
  expect(resumed.system).toEqual(initial.system)
  expect(resumed.cacheKey).toBe(initial.cacheKey)
  const current = resumed.messages.at(-1)?.content
  expect(frame.updatedBy).toBe('Dana')
  for (const { id, name, updatedAt, updatedBy } of screens) {
    expect(current).toContain(JSON.stringify({ id, name, updatedAt: new Date(updatedAt).toISOString(), updatedBy }))
  }
  expect(current).toContain(new Date(card.endedAt!).toISOString())
  expect(current).not.toContain('Updated by hand')
  expect(current).not.toContain(other.id)
  expect(await removeSnapshot(card.id)).toEqual([...history, second])
})

it('gives another editor the task topic without resuming or replacing the requester’s session', async () => {
  const { follow } = await review()
  const other = await follow('What is this task about?', 'Choosing a headline.', 'bob')
  expect(other.messages).toHaveLength(1)
  expect(other.messages[0]?.content).toContain(question)
  expect(JSON.stringify(other.messages)).not.toContain(answer)
  const current = 'Explain that recommendation.'
  const original = await follow(current, 'It leaves space around each letter.')
  expectThread(original, [reviewExchange], current)
  expect(original.cacheKey).not.toBe(other.cacheKey)
})

it('keeps a reply generated after revocation out of chat, saved history and fallback history', async () => {
  const { id, card, follow } = await review()
  run.mockImplementationOnce(async () => {
    await store.setLinkAccess(id, 'none')
    return end('Reply returned after revocation.')
  })
  const item = (await actions.addTaskFeedback(id, card.id, 'Ann', 'A question before revocation.', 'ann'))!
  await vi.waitFor(() => expect(item.completedAt ?? item.failedAt).toBeDefined(), { timeout: 5000 })
  expect(item.failedAt).toBeDefined()
  expect(item.reply).toBeUndefined()
  expect(await removeSnapshot(card.id)).toEqual([reviewExchange])
  await store.setLinkAccess(id, 'edit')
  const current = 'Resume with the original recommendation.'
  expectThread(await follow(current, 'Here it is.'), [reviewExchange], current)
})
