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
const profile = (modelInstructions?: string) => ({
  modelInstructions,
  toolMode: undefined,
  autoCompactTokenLimit: undefined,
  effectiveContextWindowPercent: undefined,
  contextWindow: undefined,
  webSearch: undefined,
})
const capabilities = vi.fn<NonNullable<AgentModel['capabilities']>>(async () => profile())
vi.mock('../server/taskRunner.ts', () => ({
  pickRunner: async (userId: string): Promise<AgentModel> => ({
    provider: 'chatgpt',
    label: 'Fake',
    userId,
    run,
    capabilities,
  }),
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

it('interrupts only the active generation and records an authenticated direction once', async () => {
  const { steerRun } = await import('../server/resident/liveRun.ts')
  const { id, card } = await review()
  let signal: AbortSignal | undefined
  run
    .mockReset()
    .mockImplementationOnce(
      (req) =>
        new Promise((_, reject) => {
          signal = req.signal!
          signal.addEventListener('abort', () => reject(signal!.reason))
        }),
    )
    .mockResolvedValueOnce(end('Updated.'))
  const item = (await actions.addTaskFeedback(id, card.id, 'Ann', 'What else?', 'ann'))!
  await vi.waitFor(() => expect(signal).toBeDefined(), { timeout: 5000 })
  const attempt = item.orbitAttempt!
  const input = { id: 'steer-one', text: 'Keep the original title' }
  expect(await steerRun(id, attempt, 'bob', input)).toBe(false)
  expect(await steerRun('other', attempt, 'ann', input)).toBe(false)
  expect(signal!.aborted).toBe(false)
  const send = () => steerRun(id, attempt, 'ann', input)
  expect(await Promise.all([send(), send()])).toEqual([true, true])
  await vi.waitFor(() => expect(item.completedAt).toBeDefined(), { timeout: 5000 })
  expect(signal!.aborted).toBe(true)
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]![0].messages.at(-1)?.content).toBe(input.text)
  expect(item.guidance).toEqual([input])
  expect(await send()).toBe(false)
  await settle()
  const [stored] = await db.select().from(schema.feedback).where(eq(schema.feedback.id, item.id))
  expect(stored).toMatchObject({ guidance: [input], orbitCheckpoint: null, orbitPhase: null })
  expect((await removeSnapshot(card.id)).at(-1).prompt).toContain(input.text)
})

it('recovers the exact tool exchange from Postgres after eviction and pauses ambiguous or host work', async () => {
  const { settleInterruptedWork } = await import('../server/db/persist.ts')
  const { onFeedback } = await import('../server/resident.ts')
  const { id, card } = await review()
  let during: typeof schema.feedback.$inferSelect | undefined
  capabilities.mockResolvedValueOnce(profile('Initial model base'))
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'look', name: 'list_frames', input: {} }],
    })
    .mockImplementationOnce(async () => {
      ;[during] = await db.select().from(schema.feedback).where(eq(schema.feedback.canvasId, id))
      return end('A transient answer.')
    })
  const item = (await actions.addTaskFeedback(id, card.id, 'Ann', 'Review again', 'ann'))!
  await vi.waitFor(() => expect(item.completedAt).toBeDefined(), { timeout: 5000 })
  expect(during!.orbitPhase).toBe('ready')
  expect(during!.orbitCheckpoint).toContain('look')
  expect(run.mock.calls.map(([req]) => req.modelInstructions)).toEqual(['Initial model base', 'Initial model base'])
  expect(during!.orbitCheckpoint).not.toContain('Initial model base')
  await settle()
  store.evictIdle(0)
  // Recreate the database at the instant the second request was in flight.
  await db
    .update(schema.feedback)
    .set({ ...during!, guidance: [{ id: 'one', text: 'Use the compact version' }] })
    .where(eq(schema.feedback.id, item.id))
  await db
    .insert(schema.feedback)
    .values(['executing', 'host'].map((orbitPhase) => ({ ...during!, id: 'pause-' + orbitPhase, orbitPhase })))
  const recovered = await settleInterruptedWork()
  expect(recovered.has(id)).toBe(true)
  const rows = await db.select().from(schema.feedback).where(eq(schema.feedback.canvasId, id))
  expect(rows.filter((r) => r.failedAt).length).toBe(2)
  expect(rows.find((r) => r.id === item.id)).toMatchObject({ deliveredAt: null, claimedBy: null, failedAt: null })
  run.mockReset().mockResolvedValueOnce(end('Recovered.'))
  capabilities.mockResolvedValueOnce(profile('Current model base'))
  onFeedback(id)
  await vi.waitFor(
    async () => expect((await actions.feedback(id)).find((f) => f.id === item.id)?.reply).toBe('Recovered.'),
    { timeout: 5000 },
  )
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0].modelInstructions).toBe('Current model base')
  const messages = run.mock.calls[0]![0].messages
  expect(JSON.stringify(messages)).toContain('"tool_use_id":"look"')
  expect(messages.at(-1)?.content).toBe('Use the compact version')
})

it('resumes saved frame work after a cold read and requires fresh visual verification', async ({ onTestFinished }) => {
  const { settleInterruptedWork } = await import('../server/db/persist.ts')
  const { onFeedback } = await import('../server/resident.ts')
  const { id } = store.createCanvas('Recovery', 'ann')
  const frame = store.createFrame(id, { name: 'Hero', html: '<main><h1>Before</h1></main>' }, 'Ann')!
  await settle()
  const render = vi
    .spyOn(await import('../server/previews.ts'), 'frameScreenshot')
    .mockResolvedValue(Buffer.from('private pixels'))
  onTestFinished(() => render.mockRestore())
  const shot = { type: 'tool_use' as const, id: 'preview', name: 'screenshot_frame', input: { frame_id: frame.id } }
  let atCrash: typeof schema.tasks.$inferSelect | undefined
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'change',
          name: 'edit_frame_html',
          input: { frame_id: frame.id, old_str: 'Before', new_str: 'After' },
        },
        shot,
      ],
    })
    .mockImplementationOnce(async () => {
      atCrash = (await db.select().from(schema.tasks).where(eq(schema.tasks.canvasId, id))).find((row) => row.queuedBy)
      return end('First answer')
    })
  const card = (await actions.addQueuedCard(id, 'Replace Before with After', 'Ann', undefined, undefined, 'ann'))!
  await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
  expect(card.failureReason).toBeUndefined()
  expect(atCrash?.orbitCheckpoint).not.toContain(Buffer.from('private pixels').toString('base64'))
  expect(atCrash?.orbitPhase).toBe('ready')
  const version = store.getFrame(frame.id)!.updatedAt
  await settle()
  store.evictIdle(0)
  await db.update(schema.tasks).set(atCrash!).where(eq(schema.tasks.id, card.id))
  expect((await settleInterruptedWork()).has(id)).toBe(true)
  run
    .mockReset()
    .mockResolvedValueOnce(end('Already done'))
    .mockResolvedValueOnce({ stop_reason: 'tool_use', content: [{ ...shot, id: 'verify-again' }] })
    .mockResolvedValueOnce(end('Verified again'))
  onFeedback(id)
  await vi.waitFor(async () => expect((await actions.task(id, card.id))?.reply).toBe('Verified again'), {
    timeout: 5000,
  })
  expect(run.mock.calls[1]![0].messages.at(-1)?.content).toContain('visually verified')
  expect(store.getFrame(frame.id)?.updatedAt).toBe(version)
  expect(store.getFrame(frame.id)?.html).toContain('After')
  expect(render).toHaveBeenCalledTimes(2)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'resumes an authenticated host checkpoint with its files and activity but never repeats the command',
  async ({ onTestFinished }) => {
    const { mkdtemp, rm, readFile, readdir, rename } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
    const root = await mkdtemp(join(tmpdir(), 'orbit-recovery-'))
    onTestFinished(async () => {
      unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    })
    stubEnv('TONDO_ORBIT_HOST_DIR', root)
    stubEnv('TONDO_ORBIT_HOST_USER_ID', 'ann')
    const { settleInterruptedWork } = await import('../server/db/persist.ts')
    const { onFeedback } = await import('../server/resident.ts')
    const { id } = store.createCanvas('Host recovery', 'ann')
    await settle()
    let snapshot: typeof schema.tasks.$inferSelect | undefined
    const finish = {
      stop_reason: 'tool_use' as const,
      content: [
        {
          type: 'tool_use' as const,
          id: 'answer',
          name: 'finish_without_changes',
          input: { reason: 'review', answer: 'Checked.' },
        },
      ],
    }
    run
      .mockReset()
      .mockImplementationOnce(async (req) => {
        req.onCommentary!('m', 'Checking')
        req.onCommentary!('m', 'Checking the sample')
        return {
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'command',
              name: 'workspace_exec',
              input: { command: 'printf once >> saved; echo secret-result' },
            },
          ],
        }
      })
      .mockImplementationOnce(async () => {
        snapshot = (await db.select().from(schema.tasks).where(eq(schema.tasks.canvasId, id))).find(
          (row) => row.queuedBy,
        )
        return finish
      })
      .mockResolvedValueOnce(end('Done'))
    const input = { title: 'Check a sample', userId: 'ann' }
    const plan = await actions.planSubmission(id, 'Ann', input)
    if (plan?.action !== 'queue') throw new Error('Expected fresh work')
    const card = (await actions.startSubmission(id, 'Ann', input, plan, 'ann'))!.card
    await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
    expect(card.failureReason).toBeUndefined()
    expect(snapshot?.orbitPhase).toBe('host')
    expect(snapshot?.orbitActivity?.filter((e) => e.kind === 'commentary')).toEqual([
      { seq: 1, kind: 'commentary', text: 'Checking the sample' },
    ])
    expect(JSON.stringify(card)).not.toContain('secret-result')
    await settle()
    store.evictIdle(0)
    await db.update(schema.tasks).set(snapshot!).where(eq(schema.tasks.id, card.id))
    await db
      .insert(schema.tasks)
      .values(['process', 'executing'].map((orbitPhase) => ({ ...snapshot!, orbitPhase, id: 'pause-' + orbitPhase })))
    expect((await settleInterruptedWork()).has(id)).toBe(true)
    const rows = await db.select().from(schema.tasks).where(eq(schema.tasks.canvasId, id))
    expect(rows.filter((r) => r.id.startsWith('pause-') && r.failedAt)).toHaveLength(2)
    run
      .mockReset()
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'recover', name: 'workspace_read', input: { path: 'saved' } }],
      })
      .mockResolvedValueOnce(finish)
      .mockResolvedValueOnce(end('Recovered'))
    onFeedback(id)
    await vi.waitFor(async () => expect((await actions.task(id, card.id))?.endedAt).toBeDefined(), { timeout: 5000 })
    expect(run.mock.calls[0]![0].tools.map((t) => t.name)).toContain('workspace_exec')
    expect(JSON.stringify(run.mock.calls[1]![0].messages.at(-1))).toContain('once')
    expect(await readFile(join(root, (await readdir(root))[0]!, 'saved'), 'utf8')).toBe('once')
    expect((await actions.task(id, card.id))?.orbitActivity?.map((e) => e.text)).toContain('Resuming saved work…')

    // The operator can restore a missing volume and retry the original
    // checkpoint. Another editor's retry must not inherit that grant.
    await settle()
    store.evictIdle(0)
    const directory = join(root, (await readdir(root))[0]!)
    const offline = join(root, 'offline')
    await rename(directory, offline)
    await db.update(schema.tasks).set(snapshot!).where(eq(schema.tasks.id, card.id))
    await settleInterruptedWork()
    run.mockReset()
    onFeedback(id)
    const failure = async () => (await actions.task(id, card.id))?.failureReason
    await vi.waitFor(async () => expect(await failure()).toContain('workspace is unavailable'))
    await settle()
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.id, card.id)))[0]?.orbitCheckpoint).toBe(
      snapshot!.orbitCheckpoint,
    )
    await rename(offline, directory)
    const retry = async (user: string) => {
      const input = { retry: card.id }
      const approved = await actions.planSubmission(id, user, input)
      if (approved?.action !== 'retry') throw new Error('Expected paused work')
      await actions.startSubmission(id, user, input, approved, user)
    }
    await retry('other')
    await vi.waitFor(async () => expect(await failure()).toContain('original Orbit connection'))
    expect(run).not.toHaveBeenCalled()
    run.mockResolvedValueOnce(finish).mockResolvedValueOnce(end('Restored'))
    await retry('ann')
    await vi.waitFor(async () => expect((await actions.task(id, card.id))?.endedAt).toBeDefined(), { timeout: 5000 })
    expect(JSON.stringify(run.mock.calls[0]![0].messages)).toContain('secret-result')
    expect(await readFile(join(directory, 'saved'), 'utf8')).toBe('once')
  },
)

it('retains the last settled exchange after exhausted stream retries and resumes it on explicit Retry', async () => {
  const { ModelStreamInterruptedError } = await import('../packages/model/stream.ts')
  const { id, card } = await review()
  const error = new ModelStreamInterruptedError('terminated')
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'already-read', name: 'list_frames', input: {} }],
    })
    .mockRejectedValue(error)
  const item = (await actions.addTaskFeedback(id, card.id, 'Ann', 'Review the canvas', 'ann'))!
  await vi.waitFor(() => expect(item.failedAt).toBeDefined(), { timeout: 7000 })
  expect(run).toHaveBeenCalledTimes(4)
  expect(item.failureReason).toContain('last saved step')
  expect(item.failureReason).not.toContain('terminated')
  await settle()
  const row = () => db.select().from(schema.feedback).where(eq(schema.feedback.id, item.id))
  expect((await row())[0]?.orbitCheckpoint).toContain('already-read')
  run.mockReset().mockResolvedValueOnce(end('Continued.'))
  await actions.retryTaskFeedback(id, item.id, 'Ann', 'ann')
  await vi.waitFor(() => expect(item.completedAt).toBeDefined(), { timeout: 5000 })
  expect(run).toHaveBeenCalledOnce()
  expect(JSON.stringify(run.mock.calls[0]![0].messages)).toContain('"tool_use_id":"already-read"')
  await settle()
  expect((await row())[0]?.orbitCheckpoint).toBeNull()
}, 15000)

it('checkpoints the actual nested edit and the open Codex cell before collecting wait', async ({ onTestFinished }) => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  onTestFinished(unstubAllEnvs)
  const { id } = store.createCanvas('Live cell', 'ann')
  const frame = store.createFrame(id, { name: 'Draft', html: '<main>Before</main>' }, 'Ann')!
  await settle()
  const render = vi
    .spyOn(await import('../server/previews.ts'), 'frameScreenshot')
    .mockResolvedValue(Buffer.from('private pixels'))
  onTestFinished(() => render.mockRestore())
  const code =
    'await tools.edit_frame_html(' +
    JSON.stringify({ frame_id: frame.id, old_str: 'Before', new_str: 'After' }) +
    '); text("saved");yield_control();text("finished")'
  const row = async () =>
    (await db.select().from(schema.tasks).where(eq(schema.tasks.canvasId, id))).find((r) => r.queuedBy)
  let pending: Awaited<ReturnType<typeof row>>, collected: Awaited<ReturnType<typeof row>>
  run
    .mockReset()
    .mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'script', name: 'code_mode', input: { code } }],
    })
    .mockImplementationOnce(async () => {
      pending = await row()
      return {
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'wait', name: 'wait', input: { cell_id: '1' } }],
      }
    })
    .mockImplementationOnce(async () => {
      collected = await row()
      return {
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'shot', name: 'screenshot_frame', input: { frame_id: frame.id } }],
      }
    })
    .mockResolvedValueOnce(end('Edited.'))
  const card = (await actions.addQueuedCard(id, 'Replace Before with After', 'Ann', undefined, undefined, 'ann'))!
  await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
  expect(card.failureReason).toBeUndefined()
  expect(pending?.orbitPhase).toBe('executing')
  const snapshot = JSON.parse(pending!.orbitCheckpoint!)
  expect(snapshot.history.cells).toEqual([{ id: '1', callId: 'script' }])
  expect(snapshot.pending).toContainEqual({ name: 'edit_frame_html', id: expect.any(String), outcome: 'returned' })
  expect(snapshot.state.frames).toContainEqual({ id: frame.id, version: expect.any(Number) })
  expect(collected?.orbitPhase).toBe('ready')
  expect(collected?.orbitCheckpoint).toContain('finished')
  expect(JSON.parse(collected!.orbitCheckpoint!).history.cells).toBeUndefined()
  expect(store.getFrame(frame.id)?.html).toContain('After')
})
