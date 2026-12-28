import { afterEach, expect, it, vi } from 'vitest'
import { Orbit, runAgent, type Call, type History, type Turn } from '../packages/orbit/src/index.ts'

const tools = [{ name: 'write', input_schema: { type: 'object' as const } }]
const write = (id: string): Call => ({ type: 'tool_use', name: 'write', id, input: { id } })

afterEach(() => vi.restoreAllMocks())

it.each(['abort', 'deadline'])('checkpoints a successful write without replay after mid-batch %s', async (cause) => {
  const controller = new AbortController()
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  const deadline = 2000
  const calls = [write('later'), write('first'), write('last')]
  const model = vi.fn(async (): Promise<Turn> => ({ stop_reason: 'tool_use', content: calls }))
  const guarded: string[] = []
  const writes: string[] = []
  const saved: string[] = []
  const execute = async (call: Call) => {
    writes.push(call.id)
    if (cause === 'abort') controller.abort()
    else now.mockReturnValue(deadline)
    return { content: `saved ${call.id}` }
  }

  const result = await runAgent({
    prompt: 'write',
    model,
    tools,
    execute,
    signal: controller.signal,
    deadline,
    priority: (call) => Number(call.id === 'first'),
    blocked(call) {
      guarded.push(call.id)
      return undefined
    },
    onCheckpoint(history) {
      saved.push(JSON.stringify(history))
    },
  })

  expect(result).toMatchObject({ stop: cause === 'abort' ? 'aborted' : 'limit', turns: 1 })
  expect(model).toHaveBeenCalledTimes(1)
  expect(guarded).toEqual(['first'])
  expect(writes).toEqual(['first'])
  expect(saved).toHaveLength(1)
  const checkpoint = JSON.parse(saved[0]!) as History
  expect(checkpoint).toEqual(result.history)
  const skipped = (id: string) => ({
    type: 'tool_result',
    tool_use_id: id,
    is_error: true,
    content: expect.stringMatching(cause === 'abort' ? /cancel|abort/i : /deadline|time limit/i),
  })
  expect(checkpoint.messages).toEqual([
    { role: 'user', content: 'write' },
    { role: 'assistant', content: calls },
    {
      role: 'user',
      content: [
        skipped('later'),
        { type: 'tool_result', tool_use_id: 'first', content: 'saved first' },
        skipped('last'),
      ],
    },
  ])

  const resumed = await runAgent({
    history: checkpoint,
    tools,
    execute,
    model: async ({ messages }) => {
      expect(messages).toEqual(result.history.messages)
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }
    },
  })
  expect(resumed).toMatchObject({ stop: 'complete', turns: 1, text: 'Done' })
  expect(writes).toEqual(['first'])
})

it.each(['returns', 'throws'])('skips a write when the guard cancels and %s', async (outcome) => {
  const controller = new AbortController()
  const toolCalls = ['done', 'cancel', 'queued'].map((id) => ({
    id,
    type: 'function',
    function: { name: 'write', arguments: JSON.stringify({ id }) },
  }))
  const response = { choices: [{ message: { tool_calls: toolCalls } }] }
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(response))
  const guarded: string[] = []
  const writes: string[] = []
  const agent = new Orbit({
    url: 'http://localhost/model',
    model: 'local',
    codeMode: false,
    tools,
    blocked(call) {
      guarded.push(call.id)
      if (call.id === 'cancel') {
        controller.abort()
        if (outcome === 'throws') controller.signal.throwIfAborted()
      }
      return undefined
    },
    async execute(call) {
      writes.push(call.id)
      return { content: 'saved' }
    },
  })

  const result = await agent.run('write', controller.signal)
  expect(result.stop).toBe('aborted')
  expect(send).toHaveBeenCalledTimes(1)
  expect(guarded).toEqual(['done', 'cancel'])
  expect(writes).toEqual(['done'])
  expect(agent.history.messages.at(-1)).toMatchObject({
    role: 'user',
    content: [
      { tool_use_id: 'done', content: 'saved' },
      { tool_use_id: 'cancel', is_error: true },
      { tool_use_id: 'queued', is_error: true },
    ],
  })
})
