import { getEventListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { runAgent, type Turn, type Call, type History, type CodeMode } from '../packages/orbit/src/index.ts'

afterEach(() => vi.useRealTimers())

const tool = {
  name: 'lookup',
  description: 'Look up an item',
  input_schema: { type: 'object' as const, properties: { id: { type: 'string' } } },
}
const lookup = (id: string): Call => ({ id, name: 'lookup', type: 'tool_use', input: { id } })
const calls = (...content: Call[]): Turn => ({ stop_reason: 'tool_use', content })
let programId = 0
const code = (source: string) =>
  calls({ type: 'tool_use', name: 'code_mode', id: 'program-' + ++programId, input: { code: source } })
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
    model: async () => calls(lookup('a')),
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
      expect(tools.map((t) => t.name)).toEqual(['code_mode', 'wait'])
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

it('exposes only the script grant and preserves printed output alongside a returned result', async () => {
  const result = await runAgent({
    prompt: 'check',
    tools: [{ ...tool, name: 'direct_only' }],
    execute: vi.fn(),
    codeMode: mode,
    maxTurns: 1,
    model: async ({ tools }) => {
      const description = tools.find((t) => t.name === 'code_mode')?.description
      expect(description).toContain('lookup')
      expect(description).not.toContain('direct_only')
      return code("text('ready'); console.log('detail'); return await tools.lookup({id:'a'})")
    },
  })
  expect(result.history.messages.at(-1)).toMatchObject({
    content: [{ content: JSON.stringify({ result: { id: 'a' }, output: ['ready', 'detail'] }) }],
  })
})

it('keeps printed diagnostics when a script throws and discards its pending store writes', async () => {
  const result = await runAgent({
    prompt: 'check',
    codeMode: mode,
    maxTurns: 1,
    model: async () => code("store('lost', true); text('found record 14'); throw Error('cannot edit')"),
  })
  expect(result.history.store).toBeUndefined()
  expect(result.history.messages.at(-1)).toMatchObject({
    content: [{ is_error: true, content: expect.stringMatching(/cannot edit[\s\S]*found record 14/) }],
  })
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

it('stops during retry backoff at the deadline without another model call', async () => {
  vi.useFakeTimers()
  const model = vi.fn().mockRejectedValue(Object.assign(new Error('interrupted'), { code: 'ECONNRESET' }))
  const onRetry = vi.fn()
  const run = runAgent({ prompt: 'go', deadline: Date.now() + 250, model, onRetry })
  await vi.advanceTimersByTimeAsync(250)
  expect(onRetry).toHaveBeenCalledExactlyOnceWith(1, 1)
  expect(await run).toMatchObject({ stop: 'limit', turns: 0 })
  expect(model).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects late model results before dispatch even when the deadline timer has not run', async () => {
  vi.useFakeTimers()
  const deadline = Date.now() + 100
  const execute = vi.fn()
  const onCheckpoint = vi.fn()
  const result = await runAgent({
    prompt: 'go',
    deadline,
    tools: [tool],
    execute,
    onCheckpoint,
    model: async () => {
      vi.setSystemTime(deadline)
      return calls(lookup('late'))
    },
  })
  expect(result).toMatchObject({ stop: 'limit', turns: 0, history: { messages: [{ role: 'user', content: 'go' }] } })
  expect(execute).not.toHaveBeenCalled()
  expect(onCheckpoint).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the first stop reason while a tool settles and warns that its write may persist', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const execute = vi.fn(async (_call: Call, signal: AbortSignal) => {
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    controller.abort()
    signal.throwIfAborted()
    return { content: 'unexpected' }
  })
  const run = runAgent({
    prompt: 'go',
    deadline: Date.now() + 50,
    signal: controller.signal,
    model: async () => calls(lookup('active'), lookup('queued')),
    tools: [tool],
    execute,
  })
  await vi.advanceTimersByTimeAsync(50)
  const result = await run
  expect(result.stop).toBe('limit')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(result.history.messages.at(-1)).toMatchObject({
    content: [
      { tool_use_id: 'active', is_error: true, content: expect.stringMatching(/may have taken effect/) },
      { tool_use_id: 'queued', is_error: true, content: expect.stringMatching(/Skipped/) },
    ],
  })
})

it('cleans up long deadlines and caller listeners after success and exceptions', async () => {
  vi.useFakeTimers()
  const { signal } = new AbortController()
  const deadline = Date.now() + 2_147_483_650
  const options = { prompt: 'go', deadline, signal, model: async () => answer('done') }
  const run = runAgent({
    ...options,
    model: async ({ signal }) => {
      await vi.advanceTimersByTimeAsync(2_147_483_648)
      signal.throwIfAborted()
      return answer('done')
    },
  })
  expect((await run).stop).toBe('complete')
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  const error = new Error('checkpoint failed')
  await expect(
    runAgent({
      ...options,
      onCheckpoint: () => {
        throw error
      },
    }),
  ).rejects.toBe(error)
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
})

it('checks the deadline between queued Code Mode writes before the timer runs', async ({ onTestFinished }) => {
  const deadline = Date.now() + 60_000
  const now = vi.spyOn(Date, 'now')
  onTestFinished(() => now.mockRestore())
  const execute = vi.fn(async () => {
    now.mockReturnValue(deadline)
    return 'saved'
  })
  const run = await runAgent({
    prompt: 'write',
    deadline,
    model: async () => code("store('pending', true); await Promise.all([tools.lookup({}), tools.lookup({})])"),
    codeMode: { ...mode, execute },
  })
  expect(run.stop).toBe('limit')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(run.history.store).toBeUndefined()
  expect(run.history.messages.at(-1)).toMatchObject({
    content: [{ is_error: true, content: expect.stringMatching(/Deadline reached.*may have taken effect/) }],
  })
})

it('rejects a repeated ID from a prior turn or checkpoint before any new writes', async () => {
  const execute = vi.fn(async () => ({ content: 'ok' }))
  const first = await runAgent({
    prompt: 'test',
    tools: [tool],
    execute,
    maxTurns: 1,
    model: async () => calls(lookup('a')),
  })
  await expect(
    runAgent({
      history: structuredClone(first.history),
      tools: [tool],
      execute,
      model: async () => calls(lookup('b'), lookup('a')),
    }),
  ).rejects.toThrow('Duplicate tool call ID')
  expect(execute).toHaveBeenCalledTimes(1)
  await expect(
    runAgent({ prompt: 'test', tools: [tool], execute, model: async () => calls(lookup('a')) }),
  ).rejects.toThrow('Duplicate tool call ID')
  expect(execute).toHaveBeenCalledTimes(2)
})

it('bounds consecutive progress-only turns without publishing them as answers', async () => {
  const model = vi.fn(async (): Promise<Turn> => ({ ...answer('Working'), stop_reason: 'continue' }))
  await expect(runAgent({ prompt: 'test', model })).rejects.toThrow('only progress updates')
  expect(model).toHaveBeenCalledTimes(3)
})

it.each(['text', 'image'])(
  'bounds old %s exchanges without losing instructions, the newest batch or duplicate protection',
  async (kind) => {
    const data = 'x'.repeat(4096)
    const image = [{ type: 'image', source: { type: 'base64', data } }]
    const execute = vi.fn(async () => ({ content: kind === 'text' ? data : image }))
    const result = await runAgent<typeof image>({
      prompt: 'keep me',
      tools: [tool],
      execute,
      maxTurns: 2,
      toolHistoryLimit: { textBytes: 1024, imageBytes: 2048 },
      model: async ({ turn }) => (turn === 1 ? calls(lookup('a')) : calls(lookup('b'), lookup('c'))),
    })
    expect(result.history.messages).toMatchObject([
      { role: 'user', content: 'keep me' },
      { role: 'assistant', content: [lookup('b'), lookup('c')] },
      {
        role: 'user',
        content: ['b', 'c'].map((tool_use_id) => ({ tool_use_id, content: kind === 'text' ? data : image })),
      },
    ])
    await expect(
      runAgent<typeof image>({
        history: structuredClone(result.history),
        tools: [tool],
        execute,
        model: async ({ historyTrimmed }) => {
          expect(historyTrimmed).toBe(true)
          return calls(lookup('a'))
        },
      }),
    ).rejects.toThrow('Duplicate tool call ID')
    expect(execute).toHaveBeenCalledTimes(3)
  },
)

it('never executes or replays unconfirmed calls from a token-limited generation', async () => {
  const execute = vi.fn()
  const result = await runAgent({
    tools: [tool],
    prompt: 'test',
    execute,
    model: async () => ({ ...calls(lookup('a')), stop_reason: 'max_tokens' }),
  })
  expect(execute).not.toHaveBeenCalled()
  expect(result.stop).toBe('limit')
  expect(result.history.messages).toEqual([{ role: 'user', content: 'test' }])
})

it('settles started work, pairs skipped calls, and applies steering before another generation', async () => {
  let controller = new AbortController()
  const execute = vi.fn(async () => {
    controller.abort()
    return { content: 'committed' }
  })
  const result = await runAgent({
    prompt: 'Original request',
    tools: [tool],
    execute,
    steering: {
      get signal() {
        return controller.signal
      },
      async drain() {
        controller = new AbortController()
        return ['New request']
      },
      seal() {},
    },
    model: async ({ turn, messages }) => {
      if (turn === 1) return calls(lookup('first'), lookup('second'))
      expect(messages.at(-2)?.content).toMatchObject([
        { tool_use_id: 'first', content: 'committed' },
        { tool_use_id: 'second', is_error: true },
      ])
      expect(messages.at(-1)?.content).toBe('New request')
      return answer('Updated')
    },
  })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(result.text).toBe('Updated')
})

it('rolls up evicted exchanges, retains the latest and resumes with the previous summary', async () => {
  let saved: History | undefined
  const compact = vi.fn(async (previous: string, removed: History['messages']) => {
    expect(saved?.messages.slice(-4, -2)).toEqual(removed)
    expect(saved?.messages.at(-1)?.content).toMatchObject([{ tool_use_id: previous ? '3' : '2' }])
    expect(removed).toHaveLength(2)
    return previous + ' receipt'
  })
  const result = await runAgent({
    prompt: 'Keep my brief',
    beforeModel: async (history) => {
      saved = history
    },
    tools: [tool],
    compact,
    toolHistoryLimit: { textBytes: 200, imageBytes: 10 },
    execute: async () => ({ content: 'long'.repeat(100) }),
    model: async ({ turn, messages }) => {
      if (turn === 4) {
        expect(messages[0]?.content).toContain('receipt receipt')
        expect(messages[1]?.content).toBe('Keep my brief')
        expect(messages.at(-1)?.content).toMatchObject([{ tool_use_id: '3' }])
        return answer('Done')
      }
      return calls(lookup(String(turn)))
    },
  })
  expect(compact).toHaveBeenCalledTimes(2)
  expect(result.history.summary).toBe(' receipt receipt')
  expect(result.history.retiredCallIds).toEqual(['1', '2'])
})

it('uses a tool-free summary request without thinking blocks or pixels and falls back on failure', async () => {
  const { compact } = await import('../server/resident/compact.ts')
  const run = vi.fn(async () => answer('The hero needs verification.'))
  const history: import('../server/resident/checkpoint.ts').Transcript['messages'] = [
    {
      role: 'assistant',
      content: [{ type: 'thinking', signature: 'signed', thinking: 'private thinking' }, lookup('one')],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'one',
          content: [
            { type: 'text', text: 'created frame hero' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'private pixels' } },
          ],
        },
      ],
    },
  ]
  const signal = new AbortController().signal
  expect(await compact('Previous', history, signal, run)).toBe('The hero needs verification.')
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ tools: [], signal }))
  expect(JSON.stringify(run.mock.calls)).not.toContain('private')
  run.mockRejectedValueOnce(new Error('unavailable'))
  expect(await compact('Previous', history, signal, run)).toContain('created frame hero')
})

it('uses provider token pressure including cached input before the local byte cap', async () => {
  const compact = vi.fn(async () => 'saved result')
  const result = await runAgent({
    prompt: 'Original',
    tools: [tool],
    contextWindow: 10000,
    toolHistoryLimit: { textBytes: 64000, imageBytes: 4096 },
    compact,
    execute: async () => ({ content: 'ok' }),
    model: async ({ turn }) =>
      turn < 3
        ? {
            ...calls(lookup('call-' + turn)),
            usage: {
              inputTokens: turn === 1 ? 200 : 8800,
              outputTokens: 300,
              cachedInputTokens: turn === 1 ? 0 : 8100,
            },
          }
        : answer('Done'),
  })
  expect(compact).toHaveBeenCalledOnce()
  expect(result.history.retiredCallIds).toEqual(['call-1'])
  expect(result.history.messages.at(-2)?.content).toMatchObject([{ tool_use_id: 'call-2' }])
})

it('compacts after a provider context refusal without replaying successful tools', async () => {
  const execute = vi.fn(async () => ({ content: 'ok' }))
  const result = await runAgent({
    prompt: 'Original',
    tools: [tool],
    execute,
    toolHistoryLimit: { textBytes: 64000, imageBytes: 4096 },
    compact: async () => 'Earlier operation succeeded',
    contextExceeded: (e) => e instanceof Error && e.message === 'too large',
    model: async ({ turn, messages }) => {
      if (turn < 3) return calls(lookup('call-' + turn))
      if (messages.length > 4) throw new Error('too large')
      expect(messages[0]?.content).toContain('Earlier operation succeeded')
      return answer('Done')
    },
  })
  expect(result.text).toBe('Done')
  expect(execute).toHaveBeenCalledTimes(2)
})
