import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTask, TaskFeedback } from '../shared/types'
import { chatTurns } from '../src/lib/agentChat'

/* Tasks mirror into Postgres and broadcast; these tests read what is written. */
const saved = vi.hoisted(() => ({ tasks: [] as AgentTask[], feedback: [] as TaskFeedback[] }))
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  saveTask: (_canvasId: string, task: AgentTask) => saved.tasks.push({ ...task }),
  saveFeedback: (fb: TaskFeedback) => saved.feedback.push({ ...fb }),
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
}))

const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')

/**
 * The Agents tab shows a chat: each prompt from the composer and the agent's
 * answer under it. The answer is the run's closing words, kept on the card
 * (and on feedback left on it) so it survives a reload.
 */

let canvasId: string
let sent: unknown[]

beforeEach(() => {
  sent = []
  saved.tasks.length = 0
  saved.feedback.length = 0
  actions.wire(
    (_canvasId: string, msg: unknown) => sent.push(msg),
    () => {},
  )
  actions.hydrateLogs({
    tasks: new Map(),
    feedback: new Map(),
    decisions: new Map(),
    proposals: new Map(),
  })
  canvasId = store.createCanvas('chat', 'kevin').id
})

describe('recordWorkReply', () => {
  it('keeps the closing words and the model on the card, saves and broadcasts it', async () => {
    const card = (await actions.addQueuedCard(canvasId, 'Make the hero bolder', 'Kevin', ['doop'], [], 'u1'))!
    await actions.recordWorkReply(
      canvasId,
      { cardIds: [card.id], feedbackIds: [] },
      '  Bolder headline, tighter hero.  ',
      'ChatGPT (gpt-6.2, medium effort)',
    )
    expect((await actions.tasks(canvasId)).find((t) => t.id === card.id)?.reply).toBe('Bolder headline, tighter hero.')
    expect(saved.tasks.at(-1)).toMatchObject({
      reply: 'Bolder headline, tighter hero.',
      ranOn: 'ChatGPT (gpt-6.2, medium effort)',
    })
    expect(sent).toContainEqual({
      type: 'task',
      task: expect.objectContaining({ id: card.id, reply: expect.any(String) }),
    })
  })

  it('answers feedback on a card too', async () => {
    const card = (await actions.addQueuedCard(canvasId, 'Make the hero bolder', 'Kevin', ['doop'], [], 'u1'))!
    const fb = (await actions.addTaskFeedback(canvasId, card.id, 'Kevin', 'Now try it in blue', 'u1'))!
    await actions.recordWorkReply(
      canvasId,
      { cardIds: [], feedbackIds: [fb.id] },
      'Switched the accent to blue.',
      'Doop',
    )
    expect((await actions.feedback(canvasId)).find((f) => f.id === fb.id)?.reply).toBe('Switched the accent to blue.')
    expect(saved.feedback.at(-1)?.reply).toBe('Switched the accent to blue.')
    expect((await actions.tasks(canvasId)).find((t) => t.id === card.id)?.reply).toBeUndefined()
  })

  it('ignores empty words and bounds a runaway answer', async () => {
    const card = (await actions.addQueuedCard(canvasId, 'Hero', 'Kevin', ['doop'], [], 'u1'))!
    await actions.recordWorkReply(canvasId, { cardIds: [card.id], feedbackIds: [] }, '   ', 'Doop')
    expect((await actions.tasks(canvasId))[0]?.reply).toBeUndefined()
    await actions.recordWorkReply(canvasId, { cardIds: [card.id], feedbackIds: [] }, 'x'.repeat(5000), 'Doop')
    expect((await actions.tasks(canvasId))[0]?.reply).toHaveLength(4000)
  })
})

describe('chatTurns', () => {
  const card = (over: Partial<AgentTask>): AgentTask => ({
    id: 'c',
    agentName: '',
    color: '#000',
    status: 'prompt',
    startedAt: 1,
    queuedBy: 'Kevin',
    queuedByUserId: 'u1',
    ...over,
  })

  it('names the external harness on a default-role task and its feedback while keeping specialist names', () => {
    const runner = { provider: 'claude-local' as const }
    const tasks = [
      card({ agentName: 'Doop', agentKey: 'external', runner }),
      card({ id: 'other', agentName: 'Copywriter', runner }),
    ]
    const reply = {
      id: 'f',
      taskId: 'c',
      canvasId: 'x',
      agentName: 'Doop',
      agentKey: 'external',
      claimedBy: 'Doop',
      from: 'Kevin',
      text: 'More',
      at: 2,
      runner,
    }
    expect(chatTurns(tasks, [reply], 'u1').map((turn) => [turn.agentName, turn.agentKey])).toEqual([
      ['Claude Code', 'external'],
      ['Copywriter', 'Copywriter'],
      ['Claude Code', 'Doop'],
    ])
  })

  it('lists composer cards and their feedback oldest first, with who asked', () => {
    const tasks = [
      card({ id: 'b', status: 'Second', startedAt: 20, agentName: 'Doop' }),
      card({ id: 'a', status: 'First', startedAt: 10, agentName: 'Doop', endedAt: 15, reply: 'Done it.' }),
      card({ id: 'ana', status: 'Hers', startedAt: 30, queuedBy: 'Ana', queuedByUserId: 'u2' }),
    ]
    const feedback: TaskFeedback[] = [
      { id: 'f', taskId: 'a', canvasId: 'x', agentName: 'Doop', from: 'Kevin', fromUserId: 'u1', text: 'More', at: 16 },
    ]
    const turns = chatTurns(tasks, feedback, 'u1')
    expect(turns.map((t) => [t.text, t.state, t.mine])).toEqual([
      ['First', 'done', true],
      ['More', 'queued', true],
      ['Second', 'working', true],
      ['Hers', 'queued', false],
    ])
    expect(turns[0]?.reply).toBe('Done it.')
    expect(turns.map((t) => t.canReply)).toEqual([true, false, false, false])
  })

  const finished = card({ agentName: 'Doop', endedAt: 2, reply: 'Done.' })
  const followUp: TaskFeedback = {
    id: 'f',
    taskId: finished.id,
    canvasId: 'x',
    agentName: 'Doop',
    from: 'Kevin',
    fromUserId: 'u1',
    text: 'More',
    at: 3,
    completedAt: 4,
    reply: 'Updated.',
  }

  it('distinguishes external delivery from a resident run with the same name', () => {
    const item = { ...followUp, claimedBy: 'Claude', deliveredAt: 4, completedAt: undefined, reply: undefined }
    const turn = (claimedByResident: boolean) => chatTurns([finished], [{ ...item, claimedByResident }], 'u1')[1]
    expect(turn(false)).toMatchObject({ state: 'delivered', agentName: 'Claude', canReply: false })
    expect(turn(true)).toMatchObject({ state: 'working', agentName: 'Claude' })
  })

  it('links completed feedback back to the original card from reloaded history', () => {
    const turns = chatTurns([card({ id: 'newer', startedAt: 5 }), finished], [followUp], 'u1')
    expect(turns.map((t) => [t.id, t.taskId, t.canReply])).toEqual([
      ['c', 'c', true],
      ['f', 'c', true],
      ['newer', 'newer', false],
    ])
  })

  it('allows replies only to successful turns on the same requester’s successful card', () => {
    const eligibility = (parent: AgentTask, feedback: TaskFeedback, userId?: string) =>
      chatTurns([parent], [feedback], userId).map((t) => t.canReply)
    expect(eligibility({ ...finished, queuedByUserId: 'u2' }, followUp, 'u1')).toEqual([false, false])
    expect(eligibility({ ...finished, endedAt: undefined }, followUp, 'u1')).toEqual([false, false])
    expect(eligibility({ ...finished, failedAt: 2 }, followUp, 'u1')).toEqual([false, false])
    expect(eligibility(finished, { ...followUp, fromUserId: 'u2' }, 'u1')).toEqual([true, false])
    expect(eligibility(finished, { ...followUp, failedAt: 4 }, 'u1')).toEqual([true, false])
    const anonymous = { ...finished, queuedByUserId: undefined }
    expect(eligibility(anonymous, { ...followUp, fromUserId: undefined })).toEqual([false, false])
  })

  it('leaves out status tasks, structured cards and feedback on them', () => {
    const tasks = [
      card({ id: 'status', queuedBy: undefined, status: 'Working on the hero' }),
      card({ id: 'repo', kind: 'sketch' }),
    ]
    const feedback: TaskFeedback[] = [
      { id: 'f', taskId: 'status', canvasId: 'x', agentName: 'Doop', from: 'Kevin', text: 'Hm', at: 2 },
    ]
    expect(chatTurns(tasks, feedback, 'u1')).toEqual([])
  })

  it('separates saved text from the current attempt, including failed feedback and handoffs', () => {
    const earlier = { reply: 'All done!', ranOn: 'Earlier model' }
    const [queued, running, stopped, parent, failed] = chatTurns(
      [
        card({ id: 'queued', ...earlier, stage: 1 }),
        card({ id: 'running', ...earlier, agentName: 'Copywriter', claimedAt: 2 }),
        card({ id: 'stopped', ...earlier, failedAt: 4, failureReason: 'Stopped by Kevin.' }),
        { ...finished, startedAt: 2, ranOn: 'Current model', frameIds: ['hero'] },
      ],
      [{ ...followUp, ...earlier, failedAt: 5 }],
      'u1',
    )
    for (const turn of [queued, running, stopped, failed]) {
      expect(turn?.reply).toBeUndefined()
      expect(turn?.ranOn).toBeUndefined()
    }
    expect(queued?.savedReply).toBeUndefined()
    expect(running?.savedReply).toBeUndefined()
    expect(running?.claimedAt).toBe(2)
    expect(stopped).toMatchObject({ agentName: '', state: 'failed', savedReply: earlier.reply, canReply: false })
    expect(stopped?.card?.id).toBe('stopped')
    expect(parent).toMatchObject({ reply: finished.reply, ranOn: 'Current model', card: { frameIds: ['hero'] } })
    expect(failed).toMatchObject({ savedReply: earlier.reply, canRetry: true, canReply: false })
    expect(failed?.card).toBeUndefined()
  })

  it('a failed card carries its reason', () => {
    const [turn] = chatTurns([card({ agentName: 'Doop', failedAt: 5, failureReason: 'Ran out of turns' })], [], 'u1')
    expect(turn).toMatchObject({ state: 'failed', failureReason: 'Ran out of turns' })
  })
})

describe('clampRecentHeight', () => {
  it('keeps Recent tasks above its floor and the chat above its own', async () => {
    const { clampRecentHeight, MIN_CHAT_PX, MIN_RECENT_PX } = await import('../src/lib/agentsSplit')
    expect(clampRecentHeight(10, 600)).toBe(MIN_RECENT_PX)
    expect(clampRecentHeight(250.4, 600)).toBe(250)
    expect(clampRecentHeight(900, 600)).toBe(600 - MIN_CHAT_PX)
    /* a column too short for both still leaves Recent tasks its floor */
    expect(clampRecentHeight(300, 100)).toBe(MIN_RECENT_PX)
  })
})
