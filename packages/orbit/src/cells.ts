import { ToolGate } from './batch.ts'
import { runProgram, type CodeMode, type ScopedCodeMode } from './code.ts'
import type { Call, Tool, ToolOutput } from './loop.ts'

export type CellResult<T> = ToolOutput<T> & { yielded?: boolean; empty?: boolean; nestedCalls?: number }
export class CellHostError extends Error {}

export const waitTool: Tool = {
  name: 'wait',
  description: 'Wait for a yielded script. Returns only new output. Use terminate to stop it.',
  input_schema: {
    type: 'object',
    properties: {
      cell_id: { type: 'string' },
      yield_time_ms: { type: 'integer', minimum: 0 },
      max_tokens: { type: 'integer', minimum: 1 },
      terminate: { type: 'boolean' },
    },
    required: ['cell_id'],
    additionalProperties: false,
  },
}

type Observation = {
  cell_id?: string
  yield_time_ms?: number
  terminate?: boolean
  max_tokens?: number
  max_output_tokens?: number
}
export function cellOptions(call: Call) {
  const input = call.input as (Observation & { code?: string }) | null
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  let args: Observation & { code?: string } = input
  if (call.name === 'code_mode') {
    if (typeof input.code !== 'string' || !input.code.trim()) return
    const match = /^[ \t]*\/\/ @exec:([^\r\n]*)\r?\n/.exec(input.code)
    try {
      const pragma = match ? JSON.parse(match[1]!) : {}
      if (!pragma || typeof pragma !== 'object' || Array.isArray(pragma)) return
      args = {
        yield_time_ms: pragma.yield_time_ms,
        max_output_tokens: pragma.max_output_tokens,
        code: input.code.slice(match?.[0].length ?? 0),
      }
    } catch {
      return
    }
  }
  if (
    [args.yield_time_ms, args.max_output_tokens, args.max_tokens].some(
      (n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0),
    ) ||
    (args.terminate !== undefined && typeof args.terminate !== 'boolean')
  )
    return
  return args
}
type Cell<T> = {
  callId: string
  nestedCalls: number
  abort: AbortController
  done: ReturnType<typeof runProgram>
  scope?: ReturnType<ScopedCodeMode<T>['begin']>
  wake?: () => void
  printed: string[]
}
const error = (content: string) => ({ is_error: true, content })

// Cells belong to one run. A wait observes the existing VM, never replays source.
export class Cells<T> {
  private readonly cells = new Map<string, Cell<T>>()
  private readonly mode: CodeMode | ScopedCodeMode<T>
  private readonly gate: ToolGate
  private readonly store: Record<string, unknown>
  private next = 0
  private readonly notify: (id: string, text: string) => void

  constructor(
    mode: CodeMode | ScopedCodeMode<T>,
    gate: ToolGate,
    store: Record<string, unknown>,
    notify: (id: string, text: string) => void,
  ) {
    this.notify = notify
    this.mode = mode
    this.gate = gate
    this.store = store
  }

  get active() {
    return this.cells.size > 0
  }

  get pending() {
    return [...this.cells].map(([id, c]) => ({ id, callId: c.callId }))
  }

  async call(
    call: Call,
    signal: AbortSignal,
    interruption: () => string | undefined,
    preempt?: AbortSignal,
  ): Promise<CellResult<T>> {
    const starting = call.name === 'code_mode'
    const args = cellOptions(call)
    if (!args) return error('Invalid cell options.')
    const id = starting ? String(++this.next) : args.cell_id
    if (!id) return error('Missing cell ID.')
    if (starting) {
      if (this.cells.size >= 4) return error('Wait for a running cell before starting another.')
      const mode = this.mode
      const scope = 'begin' in mode ? mode.begin(call.input) : undefined
      const abort = new AbortController()
      const stopped = () => interruption() ?? (abort.signal.aborted ? 'Cell terminated.' : undefined)
      const printed: string[] = []
      let size = 0
      const print = (text: string) => {
        if ((size += text.length + 1) <= 24000) printed.push(text)
        else abort.abort()
      }
      const done = runProgram(
        'execute' in mode ? mode : { ...mode, execute: scope!.execute },
        call.input,
        this.store,
        AbortSignal.any([signal, abort.signal]),
        stopped,
        {
          gate: this.gate,
          onDispatch: () => cell.nestedCalls++,
          print,
          flush: () => printed.splice(0),
          yield: () => cell.wake?.(),
          notify: (text) => {
            if (text.trim()) this.notify(call.id, text)
          },
        },
      ).catch(() => ({ output: error('Script execution failed. Inspect prior effects before retrying.') }))
      const cell: Cell<T> = { callId: call.id, nestedCalls: 0, abort, done, scope, printed }
      this.cells.set(id, cell)
    }
    const cell = this.cells.get(id)
    if (!cell) return error('Unknown or closed cell. Inspect current state before repeating any actions.')
    if (cell.wake) return error('Cell already has a waiting observer.')
    const terminate = !starting && args.terminate
    if (terminate) cell.abort.abort()
    let timer: ReturnType<typeof setTimeout> | undefined
    const yielded = new Promise<undefined>((resolve) => {
      cell.wake = () => resolve(undefined)
      timer = setTimeout(cell.wake, Math.min(2147483647, args.yield_time_ms ?? (starting ? 30000 : 10000)))
    })
    const wake = cell.wake!
    if (preempt?.aborted) wake()
    else preempt?.addEventListener('abort', wake, { once: true })
    const result = await (terminate ? cell.done : Promise.race([cell.done, yielded]))
    preempt?.removeEventListener('abort', wake)
    clearTimeout(timer)
    cell.wake = undefined
    const printed = cell.printed.splice(0)
    const limit = Math.max(1, args.max_tokens ?? args.max_output_tokens ?? 10000) * 4
    if (!result) {
      const output = { content: 'Script running with cell ID ' + id + '\n' + printed.join('\n').slice(0, limit) }
      const drained = cell.scope?.drain?.(output) ?? output
      return { ...drained, yielded: true, empty: !printed.length && drained === output, nestedCalls: cell.nestedCalls }
    }
    this.cells.delete(id)
    const { output, writes } = result
    if (writes) {
      for (const [key, value] of Object.entries(writes.set))
        Object.defineProperty(this.store, key, { value, configurable: true, enumerable: true, writable: true })
      for (const key of writes.delete) delete this.store[key]
    }
    if (printed.length) output.content += '\n' + printed.join('\n')
    if (output.content.length > limit) output.content = output.content.slice(0, limit) + '\n[Output truncated]'
    return { ...(cell.scope?.finish(output) ?? output), nestedCalls: cell.nestedCalls }
  }

  async close() {
    const cells = [...this.cells.values()]
    this.cells.clear()
    for (const cell of cells) cell.abort.abort()
    await Promise.all(
      cells.map(async (cell) => {
        await cell.done
        cell.scope?.finish(error('Cell closed.'))
      }),
    )
  }
}
