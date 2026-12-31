import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import type { ToolInputObserver } from '../../model/provider.ts'
import type { StopReason } from '../../model/stream.ts'
import type { TurnUsage } from '../../model/usage.ts'
import type { ToolHistoryLimit } from './toolHistory.ts'
import { contextManager, type ProviderContext, type CompactionRequest } from './context.ts'
export type { ProviderContext, CompactionRequest } from './context.ts'
import { toolStream } from './toolStream.ts'
import { Cells, waitTool } from './cells.ts'
import { executeGuardedBatch, ToolGate } from './batch.ts'
import { retryModelTurn } from './retry.ts'
import { codeTool, type CodeMode, type ScopedCodeMode } from './code.ts'

export { CellHostError } from './cells.ts'
export { ModelStreamInterruptedError } from './retry.ts'
export type { ToolInputObserver } from '../../model/provider.ts'
export type { TurnUsage } from '../../model/usage.ts'
export type { CodeMode, ScopedCodeMode } from './code.ts'

export interface Tool {
  name: string
  description?: string
  input_schema: { type: 'object'; [key: string]: unknown }
}

export interface Call {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

export type Block = Call | { type: 'text'; text: string } | { type: 'thinking'; thinking: string; signature: string }
export interface Turn {
  usage?: TurnUsage
  stop_reason: StopReason
  content: Block[]
}

export interface ToolOutput<T = string> {
  content?: T | string
  is_error?: boolean
}

/** Metadata only. A draft can be abandoned without ever reaching dispatch. */
export type OrbitProgress =
  | { phase: 'tool-draft'; turn: number; tool: string }
  | { phase: 'tool-input'; turn: number; tool: string; bytes: number }
  | { phase: 'tool-start'; turn: number; tool: string }

export interface CellObservation {
  turn: number
  durationMs: number
  yielded: boolean
  error: boolean
  /** Applies to the original script only. A wait never resubmits source. */
  sourceBytes?: number
  /** Cumulative host dispatches for this cell, including earlier yields. */
  nestedCalls?: number
}

export type Message<T = string> =
  | { role: 'assistant'; content: Block[] }
  | { role: 'user'; content: string | (ToolOutput<T> & { type: 'tool_result'; tool_use_id: string })[] }

/** A checkpoint belongs to a single conversation. It contains no callbacks or live VM. */
export interface History<T = string> {
  /** Opaque provider routing hint. Never derived from the prompt or the account. */
  cacheKey?: string
  messages: Message<T>[]
  store?: Record<string, unknown>
  retiredCallIds?: string[]
  summary?: string
  context?: ProviderContext
  usage?: { total: number; after: number; prefill: number }
  /** Recovery metadata only. VM memory and live handles cannot be serialized. */
  cells?: { id: string; callId: string }[]
}

export interface AgentOptions<T = string> {
  /** Omit the prompt to continue a checkpoint waiting for its next model turn. */
  prompt?: string
  history?: History<T>
  model(request: {
    messages: Message<T>[]
    tools: Tool[]
    signal: AbortSignal
    turn: number
    cacheKey: string
    historyTrimmed: boolean
    context?: ProviderContext
    /** Optional adapter signals. Report the cumulative byte count, never partial arguments. */
    onToolStart: (name: string) => void
    onToolProgress: (name: string, bytes: number) => void
    /** Open once per item, push private deltas and dispose on completion or abandonment. */
    observeToolInput?: (tool: string) => ToolInputObserver | undefined
    /** Call on a completed item only. Prefix includes the provider replay state. */
    onToolCall: (call: Call, prefix: Block[]) => void
  }): Promise<Turn>
  tools?: Tool[]
  /** Additional provider-managed names for progress only. Never grants dispatch. */
  providerToolNames?: readonly string[]
  execute?(call: Call, signal: AbortSignal): Promise<ToolOutput<T>>
  codeMode?: CodeMode | ScopedCodeMode<T>
  maxTurns?: number
  /** Budget for past tool exchanges, independent of user and assistant text. */
  toolHistoryLimit?: ToolHistoryLimit
  /** Optional provider-advertised window, in tokens including cached input. */
  contextWindow?: number
  autoCompactTokenLimit?: number
  effectiveContextWindowPercent?: number
  autoCompactTokenLimitScope?: 'total' | 'body_after_prefix'

  /** Opt into speculative provider compaction, disabled by default as in Codex. */
  asyncCompaction?: boolean
  compactContext?(request: CompactionRequest<T>): Promise<string>
  /** Drop older media without discarding the corresponding text or call IDs. */
  omitMedia?(content: T): T
  onMediaTrim?(event: { exchanges: number; imageBytes: number }): void
  /** Reduce evicted exchanges to a rolling, private record of work. */
  compact?(
    previous: string,
    removed: Message<T>[],
    signal: AbortSignal,
    details: Pick<CompactionRequest<T>, 'reason' | 'tokens'>,
  ): Promise<string>
  /** Opt-in private parser factory. Its output never enters history or public progress. */
  observeToolInput?(tool: string, turn: number): ToolInputObserver | undefined
  onProgress?(event: OrbitProgress): void
  onCell?(event: CellObservation): void
  /** A provider explicitly rejected the request for exceeding its context window. */
  contextExceeded?(error: unknown): boolean
  /** A signal interrupts only generation. Already-started tools settle in order. */
  steering?: { readonly signal: AbortSignal; drain(): Promise<string[]>; seal(): void }
  /** Persist admission before dispatch. Includes all accepted calls in this response. */
  beforeTools?(calls: Call[]): void | Promise<void>
  /** Settled model-visible results, including cells, unknown and skipped calls. */
  onToolResult?(call: Call, result: ToolOutput<T>): void
  /** Defer requests whose host policy needs the entire batch. */
  bufferTools?: boolean
  beforeModel?(history: History<T>, turns: number): Promise<void>
  /** Epoch milliseconds. Signals in-flight work and stops the run with 'limit'. */
  deadline?: number
  signal?: AbortSignal
  onRetry?(attempt: number, turn: number): void | Promise<void>
  onTurn?(response: Turn, turn: number): void | Promise<void>
  /** Called after a complete exchange, never between a tool call and its answers. */
  onCheckpoint?(history: History<T>): void | Promise<void>
  /** Ask for another turn when an answer still needs work. */
  followUp?(response: Turn): string | undefined
  /** Run priority calls first, preserving result order. Return a reason to skip a call. */
  priority?(call: Call): number
  /** Only opt in independent reads. Every other call is a barrier. */
  parallelRead?(call: Call): boolean
  blocked?(call: Call, batch: readonly Call[]): string | undefined
}

export interface RunResult<T = string> {
  stop: 'complete' | 'refusal' | 'limit' | 'aborted'
  turns: number
  text: string
  history: History<T>
}

type Interruption = 'aborted' | 'limit'

/** The host supplies a model adapter and authorized tools. Only model generation is retried. */
export async function runAgent<T = string>(options: AgentOptions<T>): Promise<RunResult<T>> {
  const { deadline, signal: caller } = options
  if (deadline !== undefined && !Number.isFinite(deadline)) throw new Error('Invalid deadline')
  if (deadline === undefined || caller?.aborted) {
    const signal = caller ?? new AbortController().signal
    return runLoop(options, signal, () => (signal.aborted ? 'aborted' : undefined))
  }

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let reason: Interruption | undefined
  function cleanup() {
    clearTimeout(timer)
    listener?.[Symbol.dispose]()
  }
  function stop(cause: Interruption) {
    // The other source may fire while a host operation is still settling.
    if (reason) return
    reason = cause
    cleanup()
    controller.abort(cause === 'aborted' ? caller?.reason : new DOMException('Orbit deadline reached.', 'TimeoutError'))
  }
  // Also check at dispatch boundaries, since a busy turn can delay the timer.
  const stopped = () => {
    if (Date.now() >= deadline) stop('limit')
    return reason
  }
  const arm = () => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return stop('limit')
    // Node treats delays larger than a signed 32-bit integer as one millisecond.
    timer = setTimeout(arm, Math.min(Math.ceil(remaining), 2_147_483_647))
  }
  const listener = caller && addAbortListener(caller, () => stop('aborted'))
  try {
    arm()
    return await runLoop(options, controller.signal, stopped)
  } finally {
    cleanup()
  }
}

async function runLoop<T>(
  options: AgentOptions<T>,
  signal: AbortSignal,
  stopped: () => Interruption | undefined,
): Promise<RunResult<T>> {
  const { prompt, maxTurns = 32, codeMode, execute } = options
  const tools = [...(options.tools ?? [])]
  const names = new Set(tools.map((tool) => tool.name))
  if (names.size !== tools.length) throw new Error('Duplicate tool name')
  if (tools.length && !execute) throw new Error('Tools require an execute callback')
  const script = codeMode && (await codeTool(codeMode))
  if (script) {
    if (names.has(script.name)) throw new Error('code_mode is reserved when Code Mode is enabled')
    if (names.has(waitTool.name)) throw new Error('wait is reserved when Code Mode is enabled')
    tools.push(script, waitTool)
  }
  const progressTools = new Set([...tools.map((t) => t.name), ...(options.providerToolNames ?? [])])
  if (
    !(Number.isSafeInteger(maxTurns) && maxTurns > 0) &&
    !(maxTurns === Infinity && Number.isFinite(options.deadline))
  )
    throw new Error('Expected a positive turn limit or a finite deadline')

  const savedKey = options.history?.cacheKey
  const cacheKey =
    typeof savedKey === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(savedKey)
      ? savedKey
      : randomUUID()
  const messages = [...(options.history?.messages ?? [])]
  const store = { ...options.history?.store }
  if (prompt !== undefined) messages.push({ role: 'user', content: prompt })
  if (messages.at(-1)?.role !== 'user') throw new Error('Provide a prompt or a checkpoint waiting for the model')
  if (options.history?.cells?.length)
    messages.push({
      role: 'user',
      content:
        'The previous script session ended. Cells ' +
        options.history.cells.map((c) => c.id).join(', ') +
        ' are closed. Inspect prior effects before continuing. Do not repeat uncertain writes.',
    })
  const context = contextManager(options, tools, cacheKey, signal)
  const history = (): History<T> => ({
    cacheKey,
    ...context.snapshot(),
    ...(cells?.active && { cells: cells.pending }),
    messages: [...messages],
    ...(Object.keys(store).length && { store: { ...store } }),
  })
  // Check IDs across model turns, including a resumed tool checkpoint.
  const callIds = new Set(context.retired)
  for (const message of messages)
    if (message.role === 'assistant')
      for (const block of message.content) if (block.type === 'tool_use') callIds.add(block.id)
  let continuations = 0
  let turns = 0
  const end = (stop: RunResult<T>['stop'], text = '') => ({ stop, turns, text, history: history() })
  const failed = (content: string) => ({ content, is_error: true })

  const steering = options.steering
  const corrected = () => steering?.signal.aborted
  const interruption = () => {
    const stop = stopped()
    if (stop) return stop === 'limit' ? 'Deadline reached.' : 'Execution canceled.'
    if (corrected()) return 'New instructions arrived. Reassess before continuing.'
  }

  const gate = new ToolGate()
  const notifications: { callId: string; output: ToolOutput<T> }[] = []
  const notify = (callId: string, text: string) => notifications.push({ callId, output: { content: text } })
  const native = codeMode?.runtime === 'codex'
  const cells =
    codeMode &&
    (native
      ? (await import('./codexCells.ts')).codexCells(codeMode, gate, signal, notify)
      : new Cells(codeMode, gate, store, notify))
  // Codex sends additional custom outputs under the original exec ID. Keep
  // them with their exchange so trimming or a restart cannot orphan them.
  function deliver() {
    for (const { callId, output } of notifications.splice(0)) {
      const index = messages.findIndex(
        (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.tool_use_id === callId),
      )
      const m = messages[index]
      if (m?.role !== 'user' || !Array.isArray(m.content)) continue
      context.appended(index, callId, output)
      const content = m.content.slice()
      const i = content.findIndex((r) => r.tool_use_id === callId)
      const prev = content[i]!
      if (native) content.push({ type: 'tool_result', tool_use_id: callId, ...output })
      else {
        const a = prev.content,
          b = output.content
        const joined =
          Array.isArray(a) || Array.isArray(b)
            ? ([a, b].flatMap((v) => (Array.isArray(v) ? v : [{ type: 'text', text: String(v ?? '') }])) as T)
            : [a, b].join('\n')
        content[i] = { ...prev, ...output, content: joined }
      }
      messages[index] = { role: 'user', content }
    }
  }
  const skipped = (call: Call, reason: string) => failed('Skipped ' + call.name + '. ' + reason)
  function blocked(call: Call, calls: Call[]) {
    // A guard may itself stop the run, including by throwing the abort reason.
    try {
      const reason = stopped() ? undefined : options.blocked?.(call, calls)
      return interruption() ?? reason
    } catch (error) {
      const reason = interruption()
      if (reason) return reason
      throw error
    }
  }
  const prepare = (current: AbortSignal, overflow = false) =>
    context.prepare(messages, current, overflow, cells?.pending)
  async function dispatch(call: Call, turn: number): Promise<ToolOutput<T>> {
    try {
      if (cells && (call.name === script?.name || call.name === waitTool.name)) {
        options.onProgress?.({ phase: 'tool-start', turn, tool: call.name })
        const started = Date.now()
        const result = await cells.call(call, signal, interruption, steering?.signal)
        const code = call.name === 'code_mode' && (call.input as { code?: unknown } | null)?.code
        options.onCell?.({
          turn,
          durationMs: Date.now() - started,
          yielded: !!result.yielded,
          error: !!result.is_error,
          sourceBytes: typeof code === 'string' ? Buffer.byteLength(code) : undefined,
          nestedCalls: result.nestedCalls,
        })
        return result
      }
      if (!execute || !names.has(call.name)) return failed('Unknown tool: ' + call.name)
      return await gate.run(!!options.parallelRead?.(call), async () => {
        const reason = interruption()
        if (reason) return skipped(call, reason)
        options.onProgress?.({ phase: 'tool-start', turn, tool: call.name })
        return execute(call, signal)
      })
    } catch (error) {
      const reason = interruption()
      if (reason) return failed(`${reason} The call may have taken effect. Inspect the current state before retrying.`)
      throw error
    }
  }
  function record(content: Block[], calls: Call[], results: ToolOutput<T>[]) {
    const report = options.onToolResult
    if (report) calls.forEach((call, i) => report(call, results[i]!))
    messages.push(
      { role: 'assistant', content },
      {
        role: 'user',
        content: results.map(({ content, is_error }, i) => ({
          type: 'tool_result',
          tool_use_id: calls[i]!.id,
          content,
          ...(is_error && { is_error }),
        })),
      },
    )
  }

  try {
    while (turns < maxTurns && !stopped()) {
      const turn = turns + 1
      if (corrected()) {
        const directions = await steering!.drain()
        // Preempt observation, not the VM. Collect results that arrived
        // during sampling before showing the next user direction.
        if (cells)
          for (const { id, callId } of cells.pending) {
            const output = await cells.call(
              { id: callId, type: 'tool_use', name: 'wait', input: { cell_id: id, yield_time_ms: 0 } },
              signal,
              interruption,
            )
            if (!output.empty)
              notifications.push({ callId, output: { content: output.content, is_error: output.is_error } })
          }
        deliver()
        for (const text of directions) messages.push({ role: 'user', content: text })
        continuations = 0
        if (corrected() || stopped()) continue
      }
      deliver()
      const generation = steering ? AbortSignal.any([signal, steering.signal]) : signal
      let response: Turn
      let generating = false
      const stream = toolStream(options, generation, callIds, async (call, batch) => {
        const reason = blocked(call, batch)
        return reason ? skipped(call, reason) : dispatch(call, turn)
      })
      const pending = stream.results
      try {
        if (options.beforeModel) await options.beforeModel(history(), turns)
        if (generation.aborted) continue
        const changed = (options.toolHistoryLimit || options.compactContext) && (await prepare(generation))
        if (generation.aborted) continue
        if (changed && options.beforeModel) await options.beforeModel(history(), turns)
        if (generation.aborted) continue
        const input = context.input(messages)
        generating = true
        response = await retryModelTurn(
          () =>
            stream.sample((observeToolInput) =>
              options.model({
                messages: [...input],
                tools,
                signal: generation,
                turn,
                cacheKey,
                historyTrimmed: context.retired.size > 0,
                context: context.context,
                onToolStart(tool) {
                  if (!generation.aborted && progressTools.has(tool))
                    options.onProgress?.({ phase: 'tool-draft', turn, tool })
                },
                onToolProgress(tool, bytes) {
                  if (!generation.aborted && Number.isSafeInteger(bytes) && bytes >= 0 && progressTools.has(tool))
                    options.onProgress?.({ phase: 'tool-input', turn, tool, bytes })
                },
                observeToolInput:
                  observeToolInput && ((name) => (progressTools.has(name) ? observeToolInput(name, turn) : undefined)),
                onToolCall: stream.onToolCall,
              }),
            ),
          {
            signal: generation,
            isCanceled: () => !!stopped(),
            onRetry: (attempt) => options.onRetry?.(attempt, turn),
          },
        )
      } catch (error) {
        if (stopped()) break
        if (corrected()) continue
        // An explicit context rejection produced no tool calls. Keep the latest
        // exchange, compact the rest, and retry only if this shrank the request.
        if (generating && options.contextExceeded?.(error) && (await prepare(generation, true))) continue
        throw error
      }
      if (!pending.size && (stopped() || corrected())) continue
      turns++
      // Only the adapter knows if individual calls survived truncation. It can
      // return those as tool_use. Never execute an unconfirmed partial batch.
      if (response.stop_reason === 'max_tokens' && response.content.some((block) => block.type === 'tool_use'))
        response = { ...response, content: response.content.filter((block) => block.type !== 'tool_use') }
      await options.onTurn?.(response, turn)
      if (!pending.size && stopped()) break
      if (!pending.size && corrected()) continue
      const { content, stop_reason } = response
      if (response.usage) context.observe(response.usage, messages.length + 1)
      const assistant = { role: 'assistant' as const, content }
      const calls = content.filter((block) => block.type === 'tool_use')
      if (stop_reason === 'refusal') {
        steering?.seal()
        if (!calls.length && content.length) messages.push(assistant)
        await options.onCheckpoint?.(history())
        return end('refusal')
      }
      if (!calls.length && stop_reason === 'tool_use') throw new Error('Model requested tools without a call')
      if (!calls.length && stop_reason === 'continue') {
        // A progress update is neither a final answer nor a new user turn.
        if (++continuations > 2) throw new Error('Model returned only progress updates')
        messages.push(assistant)
        continue
      }
      continuations = 0
      if (calls.length) {
        for (const call of calls) {
          if (!call.id) throw new Error('Missing tool call ID')
          if (callIds.has(call.id)) throw new Error('Duplicate tool call ID')
          callIds.add(call.id)
        }
        if (calls.length > pending.size) await options.beforeTools?.(calls)
        const results = await executeGuardedBatch<Call, ToolOutput<T>>(calls, {
          priority: options.priority,
          parallelRead: options.parallelRead,
          blocked: (call) => (pending.has(call.id) ? undefined : blocked(call, calls)),
          skipped,
          execute: (call) => pending.get(call.id) ?? dispatch(call, turn),
        })
        record(content, calls, results)
        deliver()
        if (options.toolHistoryLimit && !options.compact && !options.compactContext) await prepare(signal)
        if (stream.failure) {
          if (!cells?.active) await options.beforeModel?.(history(), turns)
          await options.onCheckpoint?.(history())
          throw stream.failure
        }
      } else {
        const next = cells?.active
          ? 'Collect the outstanding script results with wait before finishing.'
          : options.followUp?.(response)
        if (stopped()) break
        if (content.length) messages.push(assistant)
        if (!next) {
          steering?.seal()
          const text = content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join(' ')
          await options.onCheckpoint?.(history())
          return end(stopped() ?? (stop_reason === 'max_tokens' ? 'limit' : 'complete'), text)
        }
        messages.push({ role: 'user', content: next })
      }
      await options.onCheckpoint?.(history())
    }
    return end(stopped() ?? 'limit')
  } finally {
    context.close()
    await cells?.close()
  }
}
