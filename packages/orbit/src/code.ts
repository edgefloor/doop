import type { Tool } from './loop.ts'

type ScriptOutput<T = never> = { content: string | T; is_error?: boolean }

/** Only list capabilities that can safely be composed by generated JavaScript. */
export interface CodeMode {
  tools: Tool[]
  execute(name: string, input: unknown, signal: AbortSignal, notify?: (text: string) => void): Promise<unknown>
  timeoutMs?: number
  memoryLimitBytes?: number
  maxCalls?: number
}

/** Each invocation owns its media and any other host-only state. The VM
 * sees only the values returned by execute. Finish runs after calls settle. */
export interface ScopedCodeMode<T> extends Omit<CodeMode, 'execute'> {
  instructions: string
  begin(): {
    execute: CodeMode['execute']
    finish(output: ScriptOutput): ScriptOutput<T>
  }
}

function catalogOf(mode: CodeMode) {
  return mode.tools.map(({ name, description, input_schema }) => ({
    name,
    description,
    inputSchema: input_schema,
  }))
}

export function codeTool(mode: CodeMode | ScopedCodeMode<unknown>): Tool {
  const names = mode.tools.map((tool) => tool.name).join(', ')
  return {
    name: 'code_mode',
    description:
      'Run a JavaScript async function body. Return compact JSON or use text(value). Use store(key, value) and load(key) for session data. No imports or direct filesystem or network access. ' +
      (names
        ? 'Discover signatures with return await api("name", "other_name"), search with return await api({query:"keywords"}), or filter ALL_TOOLS by name and description. ' +
          'Call await tools.name({...}). Await each call. Changes apply immediately, even before a later error. Other tools require direct calls. ' +
          ('instructions' in mode ? mode.instructions + ' ' : '') +
          'Script tools: ' +
          names
        : 'No tools are available inside scripts.'),
    input_schema: {
      type: 'object',
      properties: { code: { type: 'string', maxLength: 32000 } },
      required: ['code'],
      additionalProperties: false,
    },
  }
}

const MAX_RESULT = 24000
const MAX_NOTICES = MAX_RESULT / 2
const TRUNCATED = '\n[Notices truncated]'

export async function runCode<T = never>(
  mode: CodeMode | ScopedCodeMode<T>,
  input: unknown,
  store: Record<string, unknown>,
  signal: AbortSignal,
  interruption?: () => string | undefined,
): Promise<{ output: ScriptOutput<T>; store?: Record<string, unknown> }> {
  if (!('begin' in mode)) return runProgram(mode, input, store, signal, interruption)
  const invocation = mode.begin()
  const result = await runProgram({ ...mode, execute: invocation.execute }, input, store, signal, interruption).catch(
    (error) => {
      // A worker failure must also release any provisional receipts.
      invocation.finish({ is_error: true, content: 'Script execution failed.' })
      throw error
    },
  )
  return { ...result, output: invocation.finish(result.output) }
}

async function runProgram(
  mode: CodeMode,
  input: unknown,
  store: Record<string, unknown>,
  signal: AbortSignal,
  interruption: () => string | undefined = () => (signal.aborted ? 'Execution canceled.' : undefined),
): Promise<{ output: ScriptOutput; store?: Record<string, unknown> }> {
  let dispatched = false
  // Keep host notices outside the VM so selecting a field or throwing can't discard them.
  let notices = ''
  const fail = (content: string) => {
    const warning = dispatched ? ' Host calls may have taken effect. Inspect the current state before retrying.' : ''
    const suffix = warning + notices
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
  // Serialize host calls even when the script uses Promise.all. Do not start queued
  // work once the VM finishes, times out or is canceled.
  let pending = Promise.resolve()
  const sandbox = new CodemodeSandbox({
    timeoutMs: mode.timeoutMs ?? 15000,
    memoryLimitBytes: mode.memoryLimitBytes ?? 32 * 1024 * 1024,
    tools: catalog.map((tool) => ({
      ...tool,
      execute(args, ctx) {
        budget()
        const result = pending.then(() => {
          // A previous host call can use up the deadline before the timer gets a turn.
          const reason = interruption()
          if (reason) throw new Error(reason)
          ctx.signal.throwIfAborted()
          dispatched = true
          // A background process or tab can outlive its initiating VM call.
          const callSignal = AbortSignal.any([signal, ctx.signal])
          return mode.execute(tool.name, args, callSignal, (text) => {
            if (ctx.signal.aborted || notices.length > MAX_NOTICES) return
            notices += `\n[${tool.name}] ${text}`
            if (notices.length > MAX_NOTICES) notices = notices.slice(0, MAX_NOTICES) + TRUNCATED
          })
        })
        pending = result.then(
          () => {},
          () => {},
        )
        return result
      },
    })),
    globals: [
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
    const result = await sandbox.execute(code, { signal: AbortSignal.any([signal, budgetController.signal]), store })
    if (budgetController.signal.aborted) return fail('Code Mode call limit reached.')
    // The sandbox includes the caller's abort reason in its error message. Keep it out of tool history.
    const reason = interruption()
    if (reason) return fail(reason)
    // The sandbox separates printed output from the return value.
    // Keep diagnostics visible without placing binary data in text history.
    const output = result.output.map((part) =>
      part.type === 'text' ? part.text : '[Script image omitted. Use a registered image tool.]',
    )
    if (!result.ok) return fail([`${result.error.kind}: ${result.error.message}`, ...output].join('\n'))
    if (result.calls.some((call) => call.status === 'cancelled'))
      return fail(['Unfinished calls. Await every tool call.', ...output].join('\n'))
    const value = result.value ?? null
    // Escaping a large notice can otherwise crowd out even a one-character answer.
    while (notices && JSON.stringify(notices).length > MAX_NOTICES)
      notices = notices.slice(0, notices.length / 2) + TRUNCATED
    const content = JSON.stringify(
      output.length || notices
        ? { result: value, ...(output.length && { output }), ...(notices && { notices: notices.trim() }) }
        : value,
    )
    if (content.length > MAX_RESULT) return fail('Result too large. Return a smaller summary.')
    const next = { ...store, ...result.storeWrites.set }
    for (const key of result.storeWrites.delete) delete next[key]
    return { output: { content }, store: next }
  } finally {
    // Cancellation stops queued work. Keep the session held until a host write
    // that already started has settled, even if the script did not await it.
    await Promise.all([sandbox.close(), pending])
  }
}
