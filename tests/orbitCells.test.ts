import { expect, it, vi } from 'vitest'
import {
  CellHostError,
  runAgent,
  type Turn,
  type Call,
  type History,
  type OrbitProgress,
  type CellObservation,
} from '../packages/orbit/index.ts'
import * as host from '../packages/orbit/src/codexHost.ts'

const tool = (name: string) => ({ name, input_schema: { type: 'object' as const } })
const call = (id: string, name: string, input: unknown = {}): Call => ({ type: 'tool_use', id, name, input })
const turn = (...content: Call[]): Turn => ({ stop_reason: 'tool_use', content })
const exec = (code: string) => turn(call('a', 'code_mode', { code }))
const wait = (id: string, terminate = false) => turn(call(id, 'wait', { cell_id: '1', terminate }))
const answer: Turn = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }
function last(messages: History['messages']) {
  const end = messages.at(-1)
  if (end?.role !== 'user' || typeof end.content === 'string') throw Error('Expected tool result')
  return end.content[0]?.content
}

it('allows draft signals without granting execution or claiming a blocked tool ran', async () => {
  const events: OrbitProgress[] = []
  const execute = vi.fn()
  await runAgent({
    prompt: 'go',
    tools: [tool('write')],
    providerToolNames: ['search'],
    execute,
    blocked: (c) => (c.name === 'write' ? 'blocked' : undefined),
    onProgress: (event) => events.push(event),
    async model({ turn: n, onToolStart, onToolProgress }) {
      if (n > 1) return answer
      onToolStart('search')
      onToolStart('write')
      onToolProgress('write', -1)
      return turn(call('a', 'search'), call('b', 'write'))
    },
  })
  expect(events).toEqual([
    { phase: 'tool-draft', turn: 1, tool: 'search' },
    { phase: 'tool-draft', turn: 1, tool: 'write' },
  ])
  expect(execute).not.toHaveBeenCalled()
})

it.for(['quickjs', 'codex'] as const)(
  'reports drafting separately from actual %s cell work without leaking source',
  async (runtime) => {
    const progress: OrbitProgress[] = []
    const observations: CellObservation[] = []
    const source = 'store("private", "ő")'
    const write = vi.fn(async () => 'private')
    const result = await runAgent({
      prompt: 'go',
      codeMode: { runtime, tools: [tool('write')], execute: write },
      onProgress: (event) => progress.push(event),
      onCell: (event) => observations.push(event),
      async model({ turn: n, onToolStart, onToolProgress, onToolCall }) {
        if (n === 1) {
          onToolStart('private')
          onToolProgress('private', 42)
          onToolStart('code_mode')
          onToolProgress('code_mode', 12)
          expect(progress).toEqual([
            { phase: 'tool-draft', turn: 1, tool: 'code_mode' },
            { phase: 'tool-input', turn: 1, tool: 'code_mode', bytes: 12 },
          ])
          expect(write).not.toHaveBeenCalled()
          const c = call('a', 'code_mode', { code: source })
          onToolCall(c, [c])
          return turn(c)
        }
        if (n === 2) return turn(call('b', 'code_mode', { code: 'await tools.write({value:load("private")})' }))
        return answer
      },
    })
    expect(result.stop).toBe('complete')
    expect(progress.slice(2)).toEqual([
      { phase: 'tool-start', turn: 1, tool: 'code_mode' },
      { phase: 'tool-start', turn: 2, tool: 'code_mode' },
    ])
    expect(observations).toMatchObject([
      { turn: 1, nestedCalls: 0, sourceBytes: Buffer.byteLength(source), error: false },
      { turn: 2, nestedCalls: 1, error: false },
    ])
    expect(write).toHaveBeenCalledOnce()
    expect(JSON.stringify({ progress, observations })).not.toContain('private')
    expect(JSON.stringify(result.history)).not.toContain('nestedCalls')
  },
)

it.for(['quickjs', 'codex'] as const)(
  'counts host calls across a %s yield without counting the wait as new source',
  async (runtime) => {
    const observations: CellObservation[] = []
    const result = await runAgent({
      prompt: 'go',
      codeMode: { runtime, tools: [tool('read')], execute: async () => 'ok' },
      onCell: (event) => observations.push(event),
      async model({ turn }) {
        if (turn === 1) return exec('await tools.read({}); await yield_control(); await tools.read({})')
        if (turn === 2) return wait('b')
        return answer
      },
    })
    expect(result.stop).toBe('complete')
    expect(observations).toMatchObject([
      { turn: 1, yielded: true, sourceBytes: expect.any(Number) },
      { turn: 2, yielded: false, nestedCalls: 2, sourceBytes: undefined },
    ])
  },
)

it('yields the printed prefix, keeps the cell alive and returns its remaining output once', async () => {
  const write = vi.fn(async () => 'saved')
  const result = await runAgent({
    prompt: 'go',
    codeMode: { tools: [tool('write')], execute: write },
    async model({ turn, messages }) {
      if (turn === 1)
        return exec(
          "text('first'); await yield_control(); text('second'); store('saved', true); return await tools.write({})",
        )
      if (turn === 2) {
        expect(last(messages)).toContain('Script running with cell ID 1')
        expect(last(messages)).toContain('first')
        return wait('b')
      }
      if (turn === 3) {
        expect(last(messages)).toContain('second')
        expect(last(messages)).not.toContain('first')
        expect(last(messages)).toContain('saved')
        return wait('c')
      }
      expect(last(messages)).toContain('closed cell')
      return answer
    },
  })
  expect(write).toHaveBeenCalledOnce()
  expect(result.history.store).toEqual({ saved: true })
})

it('returns immediately on a timer and terminates without restarting or committing pending scratch values', async () => {
  const result = await runAgent({
    prompt: 'go',
    codeMode: { tools: [], execute: vi.fn() },
    async model({ turn, messages }) {
      if (turn === 1) return exec('// @exec: {"yield_time_ms": 0}\nstore("lost",1); for(;;){}')
      if (turn === 2) {
        expect(last(messages)).toContain('Script running with cell ID 1')
        return wait('b', true)
      }
      expect(last(messages)).toMatch(/terminated|canceled/i)
      return answer
    },
  })
  expect(result.history.store).toBeUndefined()
})

it('allows parallel nested reads, drains them before a mutation and preserves call order', async () => {
  let active = 0,
    peak = 0
  const sequence: string[] = []
  const result = await runAgent({
    prompt: 'go',
    maxTurns: 1,
    codeMode: {
      tools: [tool('read'), tool('write')],
      parallelRead: (name) => name === 'read',
      async execute(name) {
        if (name === 'write') sequence.push('write at ' + active)
        else {
          peak = Math.max(peak, ++active)
          await new Promise((resolve) => setTimeout(resolve, 30))
          active--
        }
        return name
      },
    },
    model: async () => exec('return await Promise.all([tools.read({}),tools.read({}),tools.write({}),tools.read({})])'),
  })
  expect(last(result.history.messages)).toBe('["read","read","write","read"]')
  expect(peak).toBe(2)
  expect(sequence).toEqual(['write at 0'])
})

it('retains the complete checkpoint at a turn limit even when the next request needs compaction', async () => {
  const compact = vi.fn(async () => 'receipt')
  const saved: History[] = []
  const result = await runAgent({
    prompt: 'go',
    tools: [tool('read')],
    execute: async () => ({ content: 'saved' }),
    compact,
    toolHistoryLimit: { imageBytes: 1, textBytes: 1 },
    maxTurns: 2,
    onCheckpoint: (h) => {
      saved.push(h)
    },
    model: async ({ turn: n }) => turn(call(String(n), 'read')),
  })
  expect(result.history.messages).toHaveLength(5)
  expect(result.history).toEqual(saved[1])
  expect(compact).not.toHaveBeenCalled()
})

it('retains text receipts under image pressure without a summary request', async () => {
  const compact = vi.fn(async () => 'unused')
  const image = { type: 'image', source: { type: 'base64', data: 'x'.repeat(100) } }
  const result = await runAgent<(typeof image)[]>({
    prompt: 'go',
    tools: [tool('read')],
    compact,
    toolHistoryLimit: { imageBytes: 100, textBytes: 8000 },
    omitMedia: () => [],
    execute: async (call) => ({ content: call.id === '1' ? 'receipt' : [image] }),
    model: async ({ turn: n }) => (n < 4 ? turn(call(String(n), 'read')) : answer),
  })
  const history = JSON.stringify(result.history)
  expect(history).toContain('receipt')
  expect(history.split(image.source.data)).toHaveLength(2)
  expect(compact).not.toHaveBeenCalled()
})

it('installs only a completed background checkpoint and preserves the subsequent tool exchanges', async () => {
  let release!: (v: string) => void
  const checkpoint = new Promise<string>((resolve) => {
    release = resolve
  })
  const compactContext = vi.fn(async () => checkpoint)
  const result = await runAgent({
    prompt: 'go',
    tools: [tool('read')],
    execute: async () => ({ content: 'received' }),
    asyncCompaction: true,
    contextWindow: 10000,
    compactContext,
    async model({ turn: n, context }) {
      if (n === 3) {
        expect(compactContext).toHaveBeenCalledWith(expect.objectContaining({ background: true }))
        expect(context).toBeUndefined()
        release('opaque')
      }
      if (n === 4) {
        expect(context).toEqual({ data: 'opaque', after: 1 })
        return answer
      }
      return { ...turn(call(String(n), 'read')), usage: { inputTokens: n === 1 ? 10 : 7000, outputTokens: 20 } }
    },
  })
  expect(result.history.retiredCallIds).toEqual(['1'])
  expect(result.history.messages).toHaveLength(6)
})

it('settles an admitted write before applying steering that interrupts the response', async () => {
  let interrupt = new AbortController()
  const write = vi.fn(async () => {
    interrupt.abort()
    return { content: 'saved' }
  })
  const result = await runAgent({
    prompt: 'go',
    tools: [tool('write')],
    execute: write,
    steering: {
      get signal() {
        return interrupt.signal
      },
      async drain() {
        interrupt = new AbortController()
        return ['new direction']
      },
      seal() {},
    },
    async model({ turn, messages, signal, onToolCall }) {
      if (turn === 1) {
        const first = call('1', 'write')
        onToolCall(first, [first])
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
        throw new Error('interrupted')
      }
      expect(last(messages.slice(0, -1))).toBe('saved')
      expect(messages.at(-1)?.content).toBe('new direction')
      return answer
    },
  })
  expect(write).toHaveBeenCalledOnce()
  expect(result.stop).toBe('complete')
})

it('preserves receipts on a fatal streamed handler error and skips later mutations', async () => {
  let saved: History | undefined
  const executed: string[] = []
  await expect(
    runAgent({
      prompt: 'go',
      tools: [tool('write')],
      onCheckpoint: (h) => {
        saved = h
      },
      async execute(c) {
        executed.push(c.id)
        if (c.id === '2') throw new Error('write failed')
        return { content: 'saved' }
      },
      async model({ onToolCall }) {
        const calls = ['1', '2', '3'].map((id) => call(id, 'write'))
        calls.forEach((c, i) => onToolCall(c, calls.slice(0, i + 1)))
        return turn(...calls)
      },
    }),
  ).rejects.toThrow('write failed')
  expect(executed).toEqual(['1', '2'])
  expect(saved?.messages.at(-1)?.content).toMatchObject([
    { tool_use_id: '1', content: 'saved' },
    { tool_use_id: '2', is_error: true },
    { tool_use_id: '3', is_error: true },
  ])
})

it('waits for the model limit by default and keeps a correction outside the compacted prefix', async () => {
  let interrupt = new AbortController()
  const compactContext = vi.fn(async () => 'opaque')
  await runAgent({
    prompt: 'go',
    contextWindow: 10000,
    tools: [tool('read')],
    execute: async (c) => {
      if (c.id === '3') interrupt.abort()
      return { content: 'result' }
    },
    steering: {
      get signal() {
        return interrupt.signal
      },
      async drain() {
        interrupt = new AbortController()
        return ['correction']
      },
      seal() {},
    },
    compactContext,
    async model({ turn: n, context, messages }) {
      if (n === 4) {
        expect(context).toEqual({ data: 'opaque', after: 1 })
        expect(last(messages.slice(0, -1))).toBe('result')
        expect(messages.at(-1)?.content).toBe('correction')
        return answer
      }
      expect(compactContext).not.toHaveBeenCalled()
      return { ...turn(call(String(n), 'read')), usage: { inputTokens: n === 3 ? 9000 : 7000, outputTokens: 20 } }
    },
  })
  expect(compactContext).toHaveBeenCalledWith(
    expect.objectContaining({
      background: false,
      messages: expect.arrayContaining([expect.objectContaining({ role: 'assistant' })]),
    }),
  )
})

it('runs the pinned Codex V8 host, delivers notify under exec and shares store across isolates', async () => {
  const write = vi.fn(async () => 42)
  const run = await runAgent({
    prompt: 'go',
    codeMode: { runtime: 'codex', tools: [tool('write')], execute: write },
    async model({ turn: n, messages }) {
      if (n === 1) return exec('notify("update"); store("value",await tools.write({})); text(typeof process)')
      if (n === 2) {
        expect(messages.at(-1)?.content).toMatchObject([
          { tool_use_id: 'a', content: expect.stringMatching(/Output:\nundefined$/) },
          { tool_use_id: 'a', content: 'update' },
        ])
        return turn(call('b', 'code_mode', { code: 'text(load("value"))' }))
      }
      expect(last(messages)).toMatch(/Output:\n42$/)
      return answer
    },
  })
  expect(write).toHaveBeenCalledOnce()
  expect(run.stop).toBe('complete')
})

it.for(['close', 'disconnect'])(
  'handles a Codex lease %s after the execution result',
  async (end, { onTestFinished }) => {
    // Force the result stream to finish before the lease delivers its callbacks.
    const connect = host.connectHost
    const spy = vi.spyOn(host, 'connectHost').mockImplementationOnce(async (signal, invoke, notify, closed) => {
      const lost = new AbortController()
      const queued: (() => void)[] = []
      let release!: () => void
      const returned = new Promise<void>((resolve) => {
        release = resolve
      })
      const session = await connect(
        AbortSignal.any([signal, lost.signal]),
        invoke,
        (notice) => queued.push(() => notify(notice)),
        (id) => {
          void returned.then(() => {
            if (end === 'disconnect') return lost.abort()
            for (const deliver of queued) deliver()
            closed(id)
          })
        },
      )
      const execute = session.client.execute
      session.client.execute = async function* (request, options) {
        try {
          yield* execute(request, options)
        } finally {
          setImmediate(release)
        }
      }
      return session
    })
    onTestFinished(() => spy.mockRestore())
    const run = runAgent({
      prompt: 'go',
      codeMode: { runtime: 'codex', tools: [], execute: vi.fn() },
      async model({ turn: n, messages }) {
        if (n === 1) return exec('notify("first"); notify("second"); text(1)')
        expect(messages.at(-1)?.content).toMatchObject([
          { tool_use_id: 'a', content: expect.stringMatching(/Output:\n1$/) },
          { tool_use_id: 'a', content: 'first' },
          { tool_use_id: 'a', content: 'second' },
        ])
        return answer
      },
    })
    if (end === 'disconnect') await expect(run).rejects.toBeInstanceOf(CellHostError)
    else expect((await run).stop).toBe('complete')
  },
)

it.each(['quickjs', 'codex'] as const)('keeps a completed background write across steering in %s', async (runtime) => {
  let interrupt = new AbortController()
  let samples = 0
  const write = vi.fn(async () => 'saved')
  const run = await runAgent({
    prompt: 'go',
    codeMode: { runtime, tools: [tool('write')], execute: write },
    steering: {
      get signal() {
        return interrupt.signal
      },
      async drain() {
        interrupt = new AbortController()
        return ['new direction']
      },
      seal() {},
    },
    async model({ messages }) {
      if (++samples === 1) return exec('yield_control(); text(await tools.write({}))')
      if (samples === 2) {
        await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
        await new Promise((resolve) => setTimeout(resolve, 60))
        interrupt.abort()
        throw new Error('interrupted')
      }
      expect(messages.at(-1)?.content).toBe('new direction')
      expect(JSON.stringify(messages.at(-2))).toContain('saved')
      return answer
    },
  })
  expect(run.stop).toBe('complete')
  expect(write).toHaveBeenCalledOnce()
  expect(run.history.cells).toBeUndefined()
})

it('recovers the transcript of a lost Codex cell without executing its source again', async () => {
  const write = vi.fn(async () => 42)
  const codeMode = { runtime: 'codex' as const, tools: [tool('write')], execute: write }
  const run = await runAgent({
    prompt: 'go',
    codeMode,
    maxTurns: 1,
    model: async () => exec('text(await tools.write({}));yield_control(); await new Promise(r=>setTimeout(r,5000))'),
  })
  expect(run.history.cells).toMatchObject([{ callId: 'a' }])
  const resumed = await runAgent({
    history: JSON.parse(JSON.stringify(run.history)),
    codeMode,
    async model({ messages }) {
      expect(messages.at(-1)?.content).toContain('are closed')
      expect(JSON.stringify(messages.at(-2))).toContain('42')
      return answer
    },
  })
  expect(resumed.stop).toBe('complete')
  expect(write).toHaveBeenCalledOnce()
})

it('counts pending output and respects the effective full window even with prefix exclusion', async () => {
  const compactContext = vi.fn(async () => 'encrypted')
  const run = await runAgent({
    prompt: 'go',
    tools: [tool('read')],
    contextWindow: 10000,
    effectiveContextWindowPercent: 80,
    autoCompactTokenLimitScope: 'body_after_prefix',
    execute: async (c) => ({ content: c.id === '2' ? 'x'.repeat(800) : 'ok' }),
    compactContext,
    async model({ turn: n }) {
      if (n === 3) return answer
      return { ...turn(call(String(n), 'read')), usage: { inputTokens: 7800, outputTokens: 20 } }
    },
  })
  expect(compactContext).toHaveBeenCalledOnce()
  expect(run.history.context?.data).toBe('encrypted')
})

it('preempts the active Codex observation and retains its VM until wait collects the result', async () => {
  let interrupt = new AbortController()
  const write = vi.fn(async () => {
    interrupt.abort()
    return 'saved'
  })
  let collected = false
  const run = await runAgent({
    prompt: 'go',
    maxTurns: 4,
    steering: {
      get signal() {
        return interrupt.signal
      },
      async drain() {
        interrupt = new AbortController()
        return ['adjust']
      },
      seal() {},
    },
    codeMode: { runtime: 'codex', tools: [tool('write')], execute: write },
    async model({ turn: n, messages }) {
      if (n === 1) return exec('const x=await tools.write({});await new Promise(r=>setTimeout(r,300));text(x)')
      if (n === 2) {
        expect(messages.at(-1)?.content).toBe('adjust')
        expect(JSON.stringify(messages)).toContain('Script running with cell ID')
        return wait('b')
      }
      collected = String(last(messages)).includes('saved')
      return answer
    },
  })
  expect(run.stop).toBe('complete')
  expect(collected).toBe(true)
  expect(write).toHaveBeenCalledOnce()
})

it('terminates an unbounded native cell and can start a fresh isolate on the same connection', async () => {
  const result = await runAgent({
    prompt: 'go',
    maxTurns: 4,
    codeMode: { runtime: 'codex', tools: [], execute: vi.fn() },
    async model({ turn: n, messages }) {
      if (n === 1) return exec('// @exec: {"yield_time_ms": 10}\nfor(;;){}')
      if (n === 2) return wait('b', true)
      if (n === 3) {
        expect(last(messages)).toContain('Script terminated')
        return turn(call('c', 'code_mode', { code: 'text("working")' }))
      }
      expect(last(messages)).toContain('working')
      return answer
    },
  })
  expect(result.stop).toBe('complete')
})

it('keeps the original exec while a cell is live under both token and history pressure', async () => {
  const compactContext = vi.fn(async () => 'checkpoint')
  const result = await runAgent({
    prompt: 'go',
    maxTurns: 4,
    codeMode: { runtime: 'codex', tools: [], execute: vi.fn() },
    toolHistoryLimit: { textBytes: 1, imageBytes: 1 },
    contextWindow: 10,
    compactContext,
    async model({ turn: n, messages }) {
      if (n === 1) return exec('await yield_control(); await new Promise(resolve => setTimeout(resolve, 30000))')
      if (n === 2) return turn(call('b', 'code_mode', { code: 'text(1)' }))
      if (n === 3) {
        expect(compactContext).not.toHaveBeenCalled()
        expect(messages[1]?.content).toMatchObject([{ type: 'tool_use', id: 'a' }])
        return wait('c', true)
      }
      expect(last(messages)).toContain('Script terminated')
      return answer
    },
  })
  expect(result.stop).toBe('complete')
  expect(compactContext).toHaveBeenCalledOnce()
})

it('charges a late notification to its sampled exec once and retires its ID once', async () => {
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  const compactContext = vi.fn(async () => 'encrypted')
  const result = await runAgent({
    prompt: 'go',
    contextWindow: 10000,
    compactContext,
    codeMode: { runtime: 'codex', tools: [tool('read')], execute: async () => ready },
    async model({ turn: n, context }) {
      if (n === 1) return exec('await yield_control(); await tools.read({}); notify("a".repeat(2000))')
      if (n === 2) {
        release()
        return { ...wait('b'), usage: { inputTokens: 8700, outputTokens: 20 } }
      }
      expect(context?.data).toBe('encrypted')
      return answer
    },
  })
  expect(compactContext).toHaveBeenCalledOnce()
  expect(result.history.retiredCallIds).toEqual(['a'])
})

it('retains the cached prefix between batches of screenshot evictions', async () => {
  const trim = vi.fn()
  const image = { type: 'image', source: { type: 'base64', data: 'x'.repeat(100) } }
  await runAgent<(typeof image)[]>({
    prompt: 'go',
    tools: [tool('read')],
    toolHistoryLimit: { imageBytes: 500, textBytes: 20000 },
    omitMedia: () => [],
    onMediaTrim: trim,
    execute: async () => ({ content: [image] }),
    model: async ({ turn: n }) => (n < 9 ? turn(call(String(n), 'read')) : answer),
  })
  expect(trim.mock.calls).toEqual([[{ exchanges: 3, imageBytes: 300 }]])
})

it.for(['codex', 'quickjs'] as const)(
  'coalesces host status updates without losing distinct warnings on %s',
  async (runtime) => {
    const result = await runAgent({
      prompt: 'go',
      codeMode: {
        runtime,
        tools: [tool('write')],
        execute: async (_, __, ___, notify) => {
          notify?.('before', 'status')
          notify?.('individual')
          notify?.('after', 'status')
          return true
        },
      },
      model: async ({ turn: n }) => (n === 1 ? exec('await tools.write({})') : answer),
    })
    const history = JSON.stringify(result.history.messages)
    expect(history).not.toContain('before')
    expect(history).toContain('individual')
    expect(history).toContain('after')
  },
)

it('isolates private draft parsers from dispatch, progress, history and cancellation', async () => {
  const controller = new AbortController()
  const push = vi.fn()
  const dispose = vi.fn()
  const execute = vi.fn()
  const progress = vi.fn()
  const result = await runAgent({
    prompt: 'go',
    signal: controller.signal,
    tools: [tool('write')],
    execute,
    onProgress: progress,
    observeToolInput: () => ({ push, dispose }),
    async model({ observeToolInput }) {
      expect(observeToolInput?.('unknown')).toBeUndefined()
      const item = observeToolInput?.('write')
      item?.push('private fragment')
      controller.abort()
      expect(dispose).toHaveBeenCalledOnce()
      item?.push('too late')
      item?.dispose()
      return answer
    },
  })
  expect(push.mock.calls).toEqual([['private fragment']])
  expect(dispose).toHaveBeenCalledOnce()
  expect(execute).not.toHaveBeenCalled()
  expect(progress).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toContain('private fragment')
})

it('discards failed observers and closes abandoned items when the turn ends', async () => {
  const dispose = vi.fn()
  const result = await runAgent({
    prompt: 'go',
    tools: [tool('write')],
    execute: vi.fn(),
    observeToolInput: () => ({
      push() {
        throw new Error('partial input')
      },
      dispose,
    }),
    async model({ observeToolInput }) {
      observeToolInput?.('write')?.push('incomplete')
      observeToolInput?.('write')
      return answer
    },
  })
  expect(result.text).toBe('Done')
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('retains the input preview through admission and releases it on successful or failed dispatch', async () => {
  for (const fail of [false, true]) {
    const dispose = vi.fn()
    const push = vi.fn()
    const complete = vi.fn()
    const result = runAgent({
      prompt: 'go',
      tools: [tool('write')],
      observeToolInput: () => ({ push, complete, dispose }),
      beforeTools: () => {
        expect(dispose).not.toHaveBeenCalled()
      },
      async execute() {
        expect(dispose).not.toHaveBeenCalled()
        if (fail) throw new Error('test failure')
        return { content: 'written' }
      },
      async model({ turn: n, observeToolInput, onToolCall }) {
        if (n > 1) return answer
        const observer = observeToolInput?.('write')
        observer?.push('partial')
        observer?.complete?.('whole')
        const item = call('a', 'write')
        onToolCall(item, [item])
        observer?.dispose(item.id)
        observer?.push('late')
        observer?.complete?.('late')
        return turn(item)
      },
    })
    if (fail) await expect(result).rejects.toThrow('test failure')
    else expect((await result).text).toBe('Done')
    expect(dispose).toHaveBeenCalledOnce()
    expect(push.mock.calls).toEqual([['partial']])
    expect(complete.mock.calls).toEqual([['whole']])
  }
})
