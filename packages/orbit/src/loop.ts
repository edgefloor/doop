import { randomUUID } from 'node:crypto'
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
  /** Absolute time in milliseconds. Checked between turns. */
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

/** The host supplies a model adapter and authorized tools. Only model generation is retried. */
export async function runAgent<T = string>(options: AgentOptions<T>): Promise<RunResult<T>> {
  const { prompt, maxTurns = 32, signal = new AbortController().signal, codeMode, execute } = options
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

  if (options.deadline !== undefined && !Number.isFinite(options.deadline)) throw new Error('Invalid deadline')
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

  while (turns < maxTurns && Date.now() < (options.deadline ?? Infinity)) {
    if (signal.aborted) return end('aborted')
    const turn = turns + 1
    let response: Turn
    try {
      response = await retryModelTurn(() => options.model({ messages: [...messages], tools, signal, turn, cacheKey }), {
        isCanceled: () => signal.aborted,
        onRetry: (attempt) => options.onRetry?.(attempt, turn),
      })
    } catch (error) {
      if (signal.aborted) return end('aborted')
      throw error
    }
    if (signal.aborted) return end('aborted')
    turns++
    await options.onTurn?.(response, turn)
    if (signal.aborted) return end('aborted')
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
        blocked: (call) => (signal.aborted ? 'Execution canceled.' : options.blocked?.(call, calls)),
        skipped: (call, reason) => failed(`Skipped ${call.name}. ${reason}`),
        execute: async (call) => {
          if (codeMode && call.name === codeTool.name) {
            const result = await runCode(codeMode, call.input, store, signal)
            if (result.store) store = result.store
            return result.output
          }
          if (!execute || !names.has(call.name)) return failed(`Unknown tool: ${call.name}`)
          try {
            return await execute(call, signal)
          } catch (error) {
            if (signal.aborted) return failed('Execution canceled.')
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
  return end(signal.aborted ? 'aborted' : 'limit')
}
