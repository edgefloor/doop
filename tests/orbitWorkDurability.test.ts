import { afterAll, expect, it, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/pglite'
import { migratedPglite } from './support/pgliteSnapshot.ts'
import * as schema from '../server/db/schema.ts'
import { DEFAULT_ROLE_NAME } from '../shared/agents.ts'
import type { ServerMessage } from '../shared/types.ts'

const pg = await migratedPglite()
const db = drizzle(pg, { schema })
vi.mock('../server/db/index.ts', () => ({ db }))
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {}, onCardStopped: () => {} }))

const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')
const persist = await import('../server/db/persist.ts')
const { NotSaved } = await import('../server/notSaved.ts')
const sent: ServerMessage[] = []
actions.wire(
  (_id, message) => sent.push(structuredClone(message)),
  () => {},
)

afterAll(async () => {
  await persist.settleWrites(() => undefined)
  await pg.close()
})

async function board() {
  const { id } = store.createCanvas('Board', 'owner')
  const card = (await actions.addQueuedCard(id, 'Change the banner', 'Owner'))!
  const item = (await actions.addTaskFeedback(id, card.id, 'Owner', 'Try blue'))!
  sent.length = 0
  return { id, card, item }
}

it('settles competing claims in SQL and removes lost claims from the local queue without publishing them', async () => {
  const { id, card, item } = await board()
  // Bypass the process lock, as two separate servers with the same snapshot would.
  const cards = await Promise.all(
    ['One', 'Two'].map((agentName, i) =>
      persist.claimCards(id, [card], { agentName, color: '#fff', claimedAt: 10 + i }),
    ),
  )
  const feedback = await Promise.all(
    ['Three', 'Four'].map((claimedBy, i) =>
      persist.claimFeedback(id, [item], { claimedBy, claimedByResident: i === 0, deliveredAt: 20 + i }),
    ),
  )
  expect(cards.map((result) => result.won.size).sort((a, b) => a - b)).toEqual([0, 1])
  expect(feedback.map((result) => result.won.size).sort((a, b) => a - b)).toEqual([0, 1])
  expect(await actions.takeQueuedCardsFor(id, DEFAULT_ROLE_NAME)).toEqual([])
  expect(await actions.takeResidentFeedbackFor(id, DEFAULT_ROLE_NAME)).toEqual([])
  expect(await actions.nextWork(id, DEFAULT_ROLE_NAME)).toBeUndefined()
  expect(sent).toEqual([])
  const stored = await persist.readTasks(id)
  expect(stored.tasks[0]).toMatchObject(
    cards[0]!.won.size ? { agentName: 'One', claimedAt: 10 } : { agentName: 'Two', claimedAt: 11 },
  )
  expect(stored.feedback[0]).toMatchObject(
    feedback[0]!.won.size
      ? { claimedBy: 'Three', deliveredAt: 20, claimedByResident: true }
      : { claimedBy: 'Four', deliveredAt: 21, claimedByResident: false },
  )
  expect(await actions.task(id, card.id)).toEqual(stored.tasks[0])
  expect(await actions.feedback(id)).toEqual(stored.feedback)
})

it('publishes neither half of a refused reply, then commits the reply and final states on the live objects', async () => {
  const { id, card, item } = await board()
  const take = () => actions.takeQueuedCardsFor(id, DEFAULT_ROLE_NAME)
  const winners = (await Promise.all([take(), take()])).flat()
  expect(winners).toHaveLength(1)
  expect(winners[0]).toBe(card)
  const claims = (
    await Promise.all([
      actions.takeResidentFeedbackFor(id, DEFAULT_ROLE_NAME),
      actions.takeFeedbackFor(id, { name: 'External' }),
    ])
  ).flat()
  expect(claims).toHaveLength(1)
  expect(claims[0]).toBe(item)
  expect(sent.map((m) => m.type)).toEqual(['task', 'feedback'])
  sent.length = 0
  const reply = () => actions.recordWorkReply(id, { cardIds: [card.id], feedbackIds: [item.id] }, 'Done', 'Model')
  await pg.exec('alter table feedback add constraint refuse_reply check (reply is null) not valid')
  try {
    await expect(reply()).rejects.toBeInstanceOf(NotSaved)
    expect(card.reply).toBeUndefined()
    expect(item.reply).toBeUndefined()
    expect(sent).toEqual([])
    const stored = await persist.readTasks(id)
    expect(stored.tasks[0]?.reply).toBeUndefined()
    expect(stored.feedback[0]?.reply).toBeUndefined()
  } finally {
    await pg.exec('alter table feedback drop constraint refuse_reply')
  }
  await reply()
  await actions.completeTaskFeedback(id, item.id)
  await actions.completeCard(id, card.id)
  // Late frame metadata cannot restore any of the old lifecycle fields.
  persist.saveCardFrames(id, { ...card, agentName: '', endedAt: undefined, reply: undefined, frameIds: ['frame'] })
  const stored = await persist.readTasks(id)
  expect(card.endedAt).toBeDefined()
  expect(item.completedAt).toBeDefined()
  expect(stored.tasks[0]).toMatchObject({
    reply: 'Done',
    ranOn: 'Model',
    endedAt: card.endedAt,
    agentName: DEFAULT_ROLE_NAME,
    frameIds: ['frame'],
  })
  expect(stored.feedback[0]).toMatchObject({ reply: 'Done', ranOn: 'Model', completedAt: item.completedAt })
})

it('discovers a running resident reply for Live Activities after the card closes, then retires it', async () => {
  const { id, card, item } = await board()
  await actions.takeQueuedCardsFor(id, DEFAULT_ROLE_NAME)
  await actions.completeCard(id, card.id)
  expect((await persist.canvasesWithOpenTasks()).has(id)).toBe(false)
  await actions.takeResidentFeedbackFor(id, DEFAULT_ROLE_NAME)
  expect((await persist.canvasesWithOpenTasks()).has(id)).toBe(true)
  expect((await actions.canvasesWithOpenTasks()).has(id)).toBe(true)
  expect(await actions.activityTasksOf(id)).toContainEqual(
    expect.objectContaining({ id: item.id, startedAt: item.deliveredAt, status: 'Working on a reply' }),
  )
  expect(await actions.tasks(id)).toEqual([card])
  await actions.completeTaskFeedback(id, item.id)
  expect((await actions.canvasesWithOpenTasks()).has(id)).toBe(false)
})

it('keeps refused claims available, then reopens failed items for a fresh claim only after retry', async () => {
  const { id, card, item } = await board()
  const takeCard = () => actions.takeQueuedCardsFor(id, DEFAULT_ROLE_NAME)
  const takeFeedback = () => actions.takeResidentFeedbackFor(id, DEFAULT_ROLE_NAME)
  await pg.exec('alter table tasks add constraint refuse_claim check (claimed_at is null) not valid')
  await pg.exec('alter table feedback add constraint refuse_claim check (delivered_at is null) not valid')
  try {
    await expect(takeCard()).rejects.toBeInstanceOf(NotSaved)
    await expect(takeFeedback()).rejects.toBeInstanceOf(NotSaved)
    expect(card.claimedAt).toBeUndefined()
    expect(item.deliveredAt).toBeUndefined()
    expect(sent).toEqual([])
    const stored = await persist.readTasks(id)
    expect(stored.tasks[0]?.claimedAt).toBeUndefined()
    expect(stored.feedback[0]?.deliveredAt).toBeUndefined()
  } finally {
    await pg.exec('alter table tasks drop constraint refuse_claim')
    await pg.exec('alter table feedback drop constraint refuse_claim')
  }
  expect(await takeCard()).toEqual([card])
  expect(await takeFeedback()).toEqual([item])
  await actions.failCard(id, card.id, 'Failed')
  await actions.failTaskFeedback(id, item.id, 'Failed')
  expect(await takeCard()).toEqual([])
  expect(await takeFeedback()).toEqual([])
  await actions.retryCard(id, card.id, 'Owner')
  await actions.retryTaskFeedback(id, item.id, 'Owner')
  expect((await takeCard())[0]).toBe(card)
  expect((await takeFeedback())[0]).toBe(item)
  const stored = await persist.readTasks(id)
  expect(stored.tasks[0]).toMatchObject({ agentName: DEFAULT_ROLE_NAME, claimedAt: card.claimedAt })
  expect(stored.feedback[0]).toMatchObject({ claimedBy: DEFAULT_ROLE_NAME, deliveredAt: item.deliveredAt })
})
