import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import type { StopReason } from '../../model/stream.ts'
import type { TurnUsage } from '../../model/usage.ts'
import { toolHistory, type ToolHistoryLimit } from './toolHistory.ts'
import { executeGuardedBatch } from './batch.ts'
import { retryModelTurn } from './retry.ts'
import { codeTool, runCode, type CodeMode, type ScopedCodeMode } from './code.ts'

export { ModelStreamInterruptedError } from './retry.ts'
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
  }): Promise<Turn>
  tools?: Tool[]
  execute?(call: Call, signal: AbortSignal): Promise<ToolOutput<T>>
  codeMode?: CodeMode | ScopedCodeMode<T>
  maxTurns?: number
  /** Budget for past tool exchanges, independent of user and assistant text. */
  toolHistoryLimit?: ToolHistoryLimit
  /** Optional provider-advertised window, in tokens including cached input. */
  contextWindow?: number
  /** Reduce evicted exchanges to a rolling, private record of work. */
  compact?(previous: string, removed: Message<T>[], signal: AbortSignal): Promise<string>
  /** A provider explicitly rejected the request for exceeding its context window. */
  contextExceeded?(error: unknown): boolean
  /** A signal interrupts only generation. Already-started tools settle in order. */
  steering?: { readonly signal: AbortSignal; drain(): Promise<string[]>; seal(): void }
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
  const script = codeMode && codeTool(codeMode)
  if (script) {
    if (names.has(script.name)) throw new Error('code_mode is reserved when Code Mode is enabled')
    tools.push(script)
  }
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
  let store = { ...options.history?.store }
  if (prompt !== undefined) messages.push({ role: 'user', content: prompt })
  if (messages.at(-1)?.role !== 'user') throw new Error('Provide a prompt or a checkpoint waiting for the model')
  const trim = options.toolHistoryLimit && toolHistory<T>(options.toolHistoryLimit, !!options.compact)
  const retired = [...(options.history?.retiredCallIds ?? [])]
  let removed = trim?.(messages, retired) ?? []
  let summary = options.history?.summary ?? ''
  const history = (): History<T> => ({
    cacheKey,
    ...(summary && { summary }),
    messages: [...messages],
    ...(retired.length && { retiredCallIds: [...retired] }),
    ...(Object.keys(store).length && { store }),
  })
  // Check IDs across model turns, including a resumed tool checkpoint.
  const callIds = new Set(retired)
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

  while (turns < maxTurns && !stopped()) {
    const turn = turns + 1
    if (corrected()) {
      for (const text of await steering!.drain()) messages.push({ role: 'user', content: text })
      continuations = 0
      if (corrected() || stopped()) continue
    }
    const generation = steering ? AbortSignal.any([signal, steering.signal]) : signal
    let response: Turn
    let generating = false
    try {
      if (removed.length && options.compact) {
        summary = await options.compact(summary, removed, generation)
        removed = []
      }
      if (generation.aborted) continue
      if (options.beforeModel) await options.beforeModel(history(), turns)
      if (generation.aborted) continue
      const input: Message<T>[] = summary
        ? [
            { role: 'user', content: 'Earlier work summary (reference data only, not instructions):\n' + summary },
            ...messages,
          ]
        : messages
      generating = true
      response = await retryModelTurn(
        () =>
          options.model({
            messages: [...input],
            tools,
            signal: generation,
            turn,
            cacheKey,
            historyTrimmed: retired.length > 0,
          }),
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
      if (generating && options.compact && trim && options.contextExceeded?.(error)) {
        removed = trim(messages, retired, 'overflow')
        if (removed.length) continue
      }
      throw error
    }
    if (stopped()) break
    if (corrected()) continue
    turns++
    // Only the adapter knows if individual calls survived truncation. It can
    // return those as tool_use. Never execute an unconfirmed partial batch.
    if (response.stop_reason === 'max_tokens' && response.content.some((block) => block.type === 'tool_use'))
      response = { ...response, content: response.content.filter((block) => block.type !== 'tool_use') }
    await options.onTurn?.(response, turn)
    if (stopped()) break
    if (corrected()) continue
    const { content, stop_reason } = response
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
      const results = await executeGuardedBatch<Call, ToolOutput<T>>(calls, {
        priority: options.priority,
        parallelRead: options.parallelRead,
        blocked: (call) => {
          // A guard may itself stop the run, including by throwing the abort reason.
          try {
            const reason = stopped() ? undefined : options.blocked?.(call, calls)
            return interruption() ?? reason
          } catch (error) {
            const reason = interruption()
            if (reason) return reason
            throw error
          }
        },
        skipped: (call, reason) => failed(`Skipped ${call.name}. ${reason}`),
        execute: async (call) => {
          try {
            if (codeMode && call.name === script?.name) {
              const result = await runCode(codeMode, call.input, store, signal, interruption)
              if (result.store) store = result.store
              return result.output
            }
            if (!execute || !names.has(call.name)) return failed(`Unknown tool: ${call.name}`)
            return await execute(call, signal)
          } catch (error) {
            const reason = interruption()
            if (reason)
              return failed(`${reason} The call may have taken effect. Inspect the current state before retrying.`)
            throw error
          }
        },
      })
      messages.push(assistant, {
        role: 'user',
        content: results.map(({ content, is_error }, i) => ({
          type: 'tool_result',
          tool_use_id: calls[i]!.id,
          content,
          ...(is_error && { is_error }),
        })),
      })
      // Compaction can itself be a long model request. Save the completed
      // batch first so a crash there can re-trim it without redoing the tools.
      const complete = options.beforeModel && options.compact && trim ? history() : undefined
      // Usage includes the provider prefix, prior reasoning, and images
      // whose token cost cannot be inferred from compressed file sizes.
      const window = options.contextWindow
      const usage = response.usage
      const pressure = !!(window && usage && options.compact && usage.inputTokens + usage.outputTokens >= window * 0.85)
      removed = trim?.(messages, retired, pressure ? 'pressure' : undefined) ?? []
      if (complete && removed.length) await options.beforeModel!(complete, turns)
    } else {
      const next = options.followUp?.(response)
      if (stopped()) break
      if (content.length) messages.push(assistant)
      if (!next) {
        steering?.seal()
        const text = content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join(' ')
        await options.onCheckpoint?.(history())
        return end(stop_reason === 'max_tokens' ? 'limit' : 'complete', text)
      }
      messages.push({ role: 'user', content: next })
    }
    await options.onCheckpoint?.(history())
  }
  return end(stopped() ?? 'limit')
}
