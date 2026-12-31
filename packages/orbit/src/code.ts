import { ToolGate } from './batch.ts'
import type { Tool } from './loop.ts'

type ScriptOutput<T = never> = { content: string | T; is_error?: boolean }

/** Only list capabilities that can safely be composed by generated JavaScript. */
export interface CodeMode {
  tools: Tool[]
  runtime?: 'codex' | 'quickjs'
  /** Advertise the signatures of these granted tools alongside the script interface. */
  inlineTools?: ReadonlySet<string>
  execute(
    name: string,
    input: unknown,
    signal: AbortSignal,
    notify?: (text: string, key?: string) => void,
  ): Promise<unknown>
  timeoutMs?: number
  memoryLimitBytes?: number
  maxCalls?: number
  parallelRead?(name: string): boolean
}

/** Each invocation owns its media and any other host-only state. The VM
 * sees only the values returned by execute. Finish runs after calls settle. */
export interface ScopedCodeMode<T> extends Omit<CodeMode, 'execute'> {
  instructions: string
  begin(input?: unknown): {
    execute: CodeMode['execute']
    /** Return true when the host will attach this native cell output. */
    media?(kind: 'image' | 'audio', url: string): boolean
    drain?(output: ScriptOutput): ScriptOutput<T>
    finish(output: ScriptOutput): ScriptOutput<T>
  }
}

function catalogOf(mode: Pick<CodeMode, 'tools'>) {
  return mode.tools.map(({ name, description, input_schema }) => ({
    name,
    description,
    inputSchema: input_schema,
  }))
}

export async function codeTool(mode: CodeMode | ScopedCodeMode<unknown>): Promise<Tool> {
  const declarations = mode.inlineTools?.size
    ? (await import('@punch-bot/codemode/discovery')).codemodeSection(
        { tools: catalogOf(mode), namespaces: [] },
        0,
        mode.inlineTools,
      )
    : undefined
  if (mode.runtime === 'codex')
    return {
      name: 'code_mode',
      input_schema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      description: [
        'Run raw JavaScript as an async module in a fresh V8 isolate. No Node, file system, network or console. No JSON wrapper or code fences.',
        'Call await tools.name(args). Filter ALL_TOOLS by name and description for deferred tools and read their signature field. Unawaited promises are discarded when the module ends.',
        'text(value) prints output. store(key, value) and load(key) share serializable values within this session. exit() ends the script. setTimeout and clearTimeout are available.',
        'notify(value) immediately injects an additional custom tool output. yield_control() returns accumulated output while execution continues. Use wait only after receiving a running cell ID.',
        'Optional first line // @exec: {"yield_time_ms": 30000, "max_output_tokens": 10000}.',
        'instructions' in mode ? mode.instructions : '',
        declarations ?? mode.tools.map((t) => t.name).join(', '),
      ]
        .filter(Boolean)
        .join('\n'),
    }
  return {
    name: 'code_mode',
    description:
      'Run a JavaScript async function body. Return compact JSON or use text(value). Use store(key, value) and load(key) for session data. No imports or direct filesystem or network access. ' +
      'Use yield_control() to return output while continuing, then wait({cell_id}) for the rest. notify(value) emits a message. Optional first line // @exec: {"yield_time_ms": 30000}. ' +
      (mode.tools.length
        ? 'Discover signatures with return await api("name", "other_name"), search with return await api({query:"keywords"}), or filter ALL_TOOLS by name and description. ' +
          'Call await tools.name({...}). Await each call. Changes apply immediately, even before a later error. Other tools require direct calls. ' +
          ('instructions' in mode ? mode.instructions + ' ' : '') +
          (declarations ?? 'Script tools: ' + mode.tools.map((tool) => tool.name).join(', '))
        : 'No tools are available inside scripts.'),
    input_schema: {
      type: 'object',
      properties: { code: { type: 'string', maxLength: 32000 } },
      required: ['code'],
      additionalProperties: false,
    },
  }
}

function render(value: unknown) {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
}

const MAX_RESULT = 24000
const MAX_NOTICES = MAX_RESULT / 2
const TRUNCATED = '\n[Notices truncated]'

// A host tool may replace an earlier status until the next yield. Normal
// notices and notifications from user code remain ordered, individual events.
export class HostNotices {
  private readonly items = new Map<number | string, string>()
  private size = 0
  private next = 0
  private truncated = false
  add(text: string, key: string | number = this.next++) {
    this.size -= this.items.get(key)?.length ?? 0
    this.items.delete(key)
    const room = MAX_NOTICES - this.size - 1
    if (text.length > room) this.truncated = true
    if (room <= 0) return
    const saved = '\n' + text.slice(0, room)
    this.items.set(key, saved)
    this.size += saved.length
  }
  read() {
    return [...this.items.values()].join('') + (this.truncated ? TRUNCATED : '')
  }
}

export interface CellHost {
  gate: ToolGate
  onDispatch(): void
  print(text: string): void
  flush(): string[]
  yield(): void
  notify(text: string): void
}

export async function runCode<T = never>(
  mode: CodeMode | ScopedCodeMode<T>,
  input: unknown,
  store: Record<string, unknown>,
  signal: AbortSignal,
  interruption?: () => string | undefined,
): Promise<{ output: ScriptOutput<T>; store?: Record<string, unknown> }> {
  if (!('begin' in mode)) return runProgram(mode, input, store, signal, interruption)
  const invocation = mode.begin(input)
  const result = await runProgram({ ...mode, execute: invocation.execute }, input, store, signal, interruption).catch(
    (error) => {
      // A worker failure must also release any provisional receipts.
      invocation.finish({ is_error: true, content: 'Script execution failed.' })
      throw error
    },
  )
  return { ...result, output: invocation.finish(result.output) }
}

export async function runProgram(
  mode: CodeMode,
  input: unknown,
  store: Record<string, unknown>,
  signal: AbortSignal,
  interruption: () => string | undefined = () => (signal.aborted ? 'Execution canceled.' : undefined),
  cell?: CellHost,
): Promise<{
  output: ScriptOutput
  store?: Record<string, unknown>
  writes?: import('@punch-bot/codemode').CodemodeStoreWrites
}> {
  let dispatched = false
  // Keep host notices outside the VM so selecting a field or throwing can't discard them.
  const hostNotices = new HostNotices()
  const fail = (content: string) => {
    const warning = dispatched ? ' Host calls may have taken effect. Inspect the current state before retrying.' : ''
    const suffix = warning + hostNotices.read()
    return { output: { content: content.slice(0, MAX_RESULT - suffix.length) + suffix, is_error: true } }
  }
  if (signal.aborted) return fail('Execution canceled.')
  const code = input && typeof input === 'object' && 'code' in input ? input.code : null
  if (typeof code !== 'string' || !code.trim() || code.length > 32000)
    return fail('Expected 1–32000 characters of JavaScript.')
  const { CodemodeSandbox } = await import('@punch-bot/codemode')
  const { discover } = await import('@punch-bot/codemode/discovery')
  const stopped = interruption()
  if (stopped) return fail(stopped)
  const catalog = catalogOf(mode)
  const budgetController = new AbortController()
  let remaining = mode.maxCalls ?? 24
  const budget = () => {
    if (--remaining < 0) {
      budgetController.abort()
      throw new Error('Code Mode call limit reached.')
    }
  }
  const gate = cell?.gate ?? new ToolGate()
  const pending: Promise<unknown>[] = []
  const sandbox = new CodemodeSandbox({
    timeoutMs: mode.timeoutMs ?? 15000,
    memoryLimitBytes: mode.memoryLimitBytes ?? 32 * 1024 * 1024,
    tools: catalog.map((tool) => ({
      ...tool,
      execute(args, ctx) {
        budget()
        const result = gate.run(!!mode.parallelRead?.(tool.name), () => {
          // A previous host call can use up the deadline before the timer gets a turn.
          const reason = interruption()
          if (reason) throw new Error(reason)
          ctx.signal.throwIfAborted()
          dispatched = true
          // A background process or tab can outlive its initiating VM call.
          const callSignal = AbortSignal.any([signal, ctx.signal])
          cell?.onDispatch()
          return mode.execute(tool.name, args, callSignal, (text, key) => {
            if (!ctx.signal.aborted) hostNotices.add(`[${tool.name}] ${text}`, key)
          })
        })
        pending.push(result.catch(() => {}))
        return result
      },
    })),
    globals: [
      ...(cell
        ? [
            {
              name: 'yield_control',
              execute: () => {
                cell.yield()
                return null
              },
            },
            {
              name: 'notify',
              execute: (value: unknown) => {
                budget()
                cell.notify(render(value))
                return null
              },
            },
            {
              name: 'emit_text',
              execute: (value: unknown) => {
                cell.print(render(value))
                return null
              },
            },
          ]
        : []),
      {
        name: 'api',
        spread: true,
        execute(args) {
          budget()
          return discover({ tools: catalog, namespaces: [] }, 'api', args as unknown[])
        },
      },
    ],
  })
  try {
    // The sandbox buffers native text() until exit. Forward cell output to the
    // observer as it is produced, including the prefix before a timed yield.
    const source = cell
      ? `const prints = [];
      const print = (value) => { prints.push(emit_text(value)) };
      try { return await (async (text, console) => {
        ${code}
      })(print, { ...console, log: (...args) => print(args.join(' ')) }) }
      finally { await Promise.all(prints) }`
      : code
    const result = await sandbox.execute(source, { signal: AbortSignal.any([signal, budgetController.signal]), store })
    if (budgetController.signal.aborted) return fail('Code Mode call limit reached.')
    // The sandbox includes the caller's abort reason in its error message. Keep it out of tool history.
    const reason = interruption()
    if (reason) return fail(reason)
    // The sandbox separates printed output from the return value.
    // Keep diagnostics visible without placing binary data in text history.
    const output = result.output.map((part) =>
      part.type === 'text' ? part.text : '[Script image omitted. Use a registered image tool.]',
    )
    if (cell) output.unshift(...cell.flush())
    if (!result.ok) return fail([`${result.error.kind}: ${result.error.message}`, ...output].join('\n'))
    if (result.calls.some((call) => call.status === 'cancelled'))
      return fail(['Unfinished calls. Await every tool call.', ...output].join('\n'))
    const value = result.value ?? null
    // Escaping a large notice can otherwise crowd out even a one-character answer.
    let notices = hostNotices.read()
    while (notices && JSON.stringify(notices).length > MAX_NOTICES)
      notices = notices.slice(0, notices.length / 2) + TRUNCATED
    const content = JSON.stringify(
      output.length || notices
        ? { result: value, ...(output.length && { output }), ...(notices && { notices: notices.trim() }) }
        : value,
    )
    if (content.length > MAX_RESULT) return fail('Result too large. Return a smaller summary.')
    if (cell) return { output: { content }, writes: result.storeWrites }
    const next = { ...store, ...result.storeWrites.set }
    for (const key of result.storeWrites.delete) delete next[key]
    return { output: { content }, store: next }
  } finally {
    // Cancellation stops queued work. Keep the session held until a host write
    // that already started has settled, even if the script did not await it.
    await Promise.all([sandbox.close(), ...pending])
  }
}
