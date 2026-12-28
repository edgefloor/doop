import { expect, it, vi } from 'vitest'
import { runAgent, type Turn, type Call, type History, type CodeMode } from '../packages/orbit/src/index.ts'

const tool = {
  name: 'lookup',
  description: 'Look up an item',
  input_schema: { type: 'object' as const, properties: { id: { type: 'string' } } },
}
const lookup = (id: string): Call => ({ id, name: 'lookup', type: 'tool_use', input: { id } })
const calls = (...content: Call[]): Turn => ({ stop_reason: 'tool_use', content })
const code = (source: string) => calls({ type: 'tool_use', name: 'code_mode', id: 'program', input: { code: source } })
const answer = (text: string): Turn => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })
const mode: CodeMode = { tools: [tool], execute: async (_name, input) => input }

it('restores a serialized tool checkpoint and continues the conversation without repeating the call', async () => {
  const saved: string[] = []
  const execute = vi.fn(async () => ({ content: 'found' }))
  const first = await runAgent({
    prompt: 'find it',
    tools: [tool],
    execute,
    maxTurns: 1,
    model: async () => ({ ...calls(lookup('a')), stop_reason: 'max_tokens' }),
    onCheckpoint: (history) => {
      saved.push(JSON.stringify(history))
    },
  })
  expect(first.stop).toBe('limit')
  expect(saved).toHaveLength(1)
  const restored = JSON.parse(saved[0]!) as History
  const second = await runAgent({
    history: restored,
    tools: [tool],
    execute,
    model: async ({ messages }) => {
      expect(messages.at(-1)).toEqual({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'a', content: 'found' }],
      })
      return answer('Here it is')
    },
  })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(restored.messages).toHaveLength(3)
  const third = await runAgent({
    prompt: 'again?',
    history: second.history,
    model: async ({ messages }) => {
      expect(messages).toEqual([...second.history.messages, { role: 'user', content: 'again?' }])
      return answer('Yes')
    },
  })
  expect(third).toMatchObject({ text: 'Yes', turns: 1, stop: 'complete' })
})

it('preserves provider metadata, prioritizes calls and pairs skipped and unregistered results by ID', async () => {
  const signed = { ...lookup('a'), extra_content: { key: 'keep' } }
  const order: string[] = []
  const result = await runAgent({
    prompt: 'go',
    tools: [tool],
    execute: async (call) => {
      order.push(call.id)
      return { content: call.id }
    },
    model: async ({ turn }) =>
      turn === 1 ? calls(signed, lookup('b'), lookup('c'), { ...lookup('d'), name: 'other' }) : answer('ok'),
    priority: (call) => Number(call.id === 'b'),
    blocked: (call) => (call.id === 'c' ? 'blocked' : undefined),
  })
  expect(order).toEqual(['b', 'a'])
  expect(result.history.messages[1]).toMatchObject({ content: [signed, lookup('b'), lookup('c'), { name: 'other' }] })
  expect(result.history.messages[2]).toMatchObject({
    content: [
      { tool_use_id: 'a', content: 'a' },
      { tool_use_id: 'b', content: 'b' },
      { tool_use_id: 'c', is_error: true },
      { tool_use_id: 'd', is_error: true },
    ],
  })
})

it('does not execute calls on refusal, after a stop or when Code Mode is disabled', async () => {
  const execute = vi.fn(async () => ({ content: 'ok' }))
  const options = { prompt: 'go', tools: [tool], execute }
  const refused = await runAgent({ ...options, model: async () => ({ ...calls(lookup('a')), stop_reason: 'refusal' }) })
  expect(refused.stop).toBe('refusal')
  const controller = new AbortController()
  const stopped = await runAgent({
    ...options,
    signal: controller.signal,
    model: async () => {
      controller.abort()
      return calls(lookup('a'))
    },
  })
  expect(stopped.stop).toBe('aborted')
  const disabled = await runAgent({ ...options, model: async () => code('return 1'), maxTurns: 1 })
  expect(disabled.history.messages[2]).toMatchObject({ content: [{ is_error: true }] })
  expect(execute).not.toHaveBeenCalled()
})

it('uses a real WASM worker for scoped discovery, nested reads and persisted scratch values', async () => {
  const execute = vi.fn(mode.execute)
  const first = await runAgent({
    prompt: 'find',
    maxTurns: 1,
    codeMode: { ...mode, execute },
    model: async ({ tools }) => {
      expect(tools.map((t) => t.name)).toEqual(['code_mode'])
      return code(`
        const a = await tools.lookup({id:'a'})
        const b = await tools.lookup({id:'b'})
        store('ids',[a.id,b.id])
        return await api('lookup')
      `)
    },
  })
  expect(first.history.messages.at(-1)).toMatchObject({
    content: [{ content: expect.stringContaining('tools.lookup') }],
  })
  expect(execute).toHaveBeenCalledTimes(2)
  const next = await runAgent({
    history: JSON.parse(JSON.stringify(first.history)),
    codeMode: mode,
    maxTurns: 1,
    model: async () => code("return load('ids')"),
  })
  expect(next.history.messages.at(-1)).toMatchObject({ content: [{ content: '["a","b"]' }] })
  const fresh = await runAgent({
    prompt: 'new',
    codeMode: mode,
    maxTurns: 1,
    model: async () => code("return load('ids')"),
  })
  expect(fresh.history.messages.at(-1)).toMatchObject({ content: [{ content: 'null' }] })
})

it('limits host calls, drops failed scratch writes and reports a timeout back to the model', async () => {
  const execute = vi.fn(mode.execute)
  const result = await runAgent({
    prompt: 'go',
    codeMode: { ...mode, execute, maxCalls: 1, timeoutMs: 1000 },
    model: async ({ turn }) =>
      turn === 1
        ? code("store('lost',true); await tools.lookup({}); await tools.lookup({})")
        : turn === 2
          ? code('for (;;) {}')
          : answer('stopped'),
  })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(result.history.store).toBeUndefined()
  expect(result.history.messages[2]).toMatchObject({
    content: [{ is_error: true, content: expect.stringContaining('call limit') }],
  })
  expect(result.history.messages[4]).toMatchObject({
    content: [{ is_error: true, content: expect.stringContaining('timeout') }],
  })
  expect(result.text).toBe('stopped')
})

it('keeps direct tools outside the sandbox unless the host explicitly grants them', async () => {
  const execute = vi.fn(async () => ({ content: 'no' }))
  const result = await runAgent({
    prompt: 'check',
    tools: [tool],
    execute,
    codeMode: { tools: [], execute },
    maxTurns: 1,
    model: async () => code('return await tools.lookup({id:"a"})'),
  })
  expect(execute).not.toHaveBeenCalled()
  expect(result.history.messages[2]).toMatchObject({
    content: [{ is_error: true, content: expect.stringContaining('lookup') }],
  })
})

it('stops a batch when an active tool honors cancellation and checkpoints every outstanding ID', async () => {
  const controller = new AbortController()
  const execute = vi.fn(async (_call: Call, signal: AbortSignal) => {
    controller.abort()
    signal.throwIfAborted()
    return { content: 'unexpected' }
  })
  const result = await runAgent({
    prompt: 'go',
    tools: [tool],
    model: async () => calls(lookup('a'), lookup('b')),
    execute,
    signal: controller.signal,
  })
  expect(result.stop).toBe('aborted')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(result.history.messages[2]).toMatchObject({
    content: [
      { tool_use_id: 'a', is_error: true },
      { tool_use_id: 'b', is_error: true },
    ],
  })
})

it('rejects duplicate IDs before running a batch', async () => {
  const execute = vi.fn(async () => ({ content: 'ok' }))
  await expect(
    runAgent({ prompt: 'go', tools: [tool], execute, model: async () => calls(lookup('a'), lookup('a')) }),
  ).rejects.toThrow('Duplicate tool call ID')
  expect(execute).not.toHaveBeenCalled()
})

it('drains an in-flight write and drops queued calls on cancellation', async () => {
  const controller = new AbortController()
  let finished = false
  const execute = vi.fn(async () => {
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 50))
    finished = true
  })
  const run = await runAgent({
    prompt: 'write',
    signal: controller.signal,
    model: async () => code('await Promise.all([tools.lookup({}), tools.lookup({})])'),
    codeMode: { ...mode, execute },
    onCheckpoint: () => {
      expect(finished).toBe(true)
    },
  })
  expect(run.stop).toBe('aborted')
  expect(execute).toHaveBeenCalledTimes(1)
})
