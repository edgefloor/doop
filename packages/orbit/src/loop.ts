import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import type { TurnUsage } from '../../model/usage.ts'
import { executeGuardedBatch } from './batch.ts'
import { retryModelTurn } from './retry.ts'
import { codeTool, runCode, type CodeMode } from './code.ts'

export { ModelStreamInterruptedError } from './retry.ts'
export type { TurnUsage } from '../../model/usage.ts'
export type { CodeMode } from './code.ts'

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
  stop_reason: 'end_turn' | 'tool_use' | 'refusal' | 'max_tokens'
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
  }): Promise<Turn>
  tools?: Tool[]
  execute?(call: Call, signal: AbortSignal): Promise<ToolOutput<T>>
  codeMode?: CodeMode
  maxTurns?: number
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
  if (codeMode) {
    if (names.has(codeTool.name)) throw new Error('code_mode is reserved when Code Mode is enabled')
    tools.push(codeTool)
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
  const history = (): History<T> => ({ cacheKey, messages: [...messages], ...(Object.keys(store).length && { store }) })
  let turns = 0
  const end = (stop: RunResult<T>['stop'], text = '') => ({ stop, turns, text, history: history() })
  const failed = (content: string) => ({ content, is_error: true })

  const interruption = () => {
    const stop = stopped()
    if (stop) return stop === 'limit' ? 'Deadline reached.' : 'Execution canceled.'
  }

  while (turns < maxTurns && !stopped()) {
    const turn = turns + 1
    let response: Turn
    try {
      response = await retryModelTurn(() => options.model({ messages: [...messages], tools, signal, turn, cacheKey }), {
        signal,
        isCanceled: () => !!stopped(),
        onRetry: (attempt) => options.onRetry?.(attempt, turn),
      })
    } catch (error) {
      if (stopped()) break
      throw error
    }
    if (stopped()) break
    turns++
    await options.onTurn?.(response, turn)
    if (stopped()) break
    const { content, stop_reason } = response
    const assistant = { role: 'assistant' as const, content }
    // A truncated generation may still contain complete calls. Answer each ID before continuing.
    const calls = content.filter((block) => block.type === 'tool_use')
    if (stop_reason === 'refusal') {
      if (!calls.length && content.length) messages.push(assistant)
      await options.onCheckpoint?.(history())
      return end('refusal')
    }
    if (calls.length) {
      if (new Set(calls.map((call) => call.id)).size !== calls.length) throw new Error('Duplicate tool call ID')
      const results = await executeGuardedBatch<Call, ToolOutput<T>>(calls, {
        priority: options.priority,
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
            if (codeMode && call.name === codeTool.name) {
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
    } else {
      const next = options.followUp?.(response)
      if (stopped()) break
      if (content.length) messages.push(assistant)
      if (!next) {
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
