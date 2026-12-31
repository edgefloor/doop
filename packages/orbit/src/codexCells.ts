import { discover } from '@punch-bot/codemode/discovery'
import { randomUUID } from 'node:crypto'
import { addAbortListener, once } from 'node:events'
import { connectHost } from './codexHost.ts'
import { ToolKind, type ToolCall, type ExecutionOutcome } from './generated/codex.code_mode.v1_pb.js'
import type { ToolGate } from './batch.ts'
import { HostNotices, type CodeMode, type ScopedCodeMode } from './code.ts'
import type { Call } from './loop.ts'
import { CellHostError, cellOptions, type CellResult } from './cells.ts'

type Session = Awaited<ReturnType<typeof connectHost>>
type Execution<T> = {
  callId: string
  nestedCalls: number
  closed: AbortController
  cellId?: string
  scope?: ReturnType<ScopedCodeMode<T>['begin']>
  notices: HostNotices
  pending: Set<Promise<unknown>>
  interrupted: () => string | undefined
}

export function codexCells<T>(
  mode: CodeMode | ScopedCodeMode<T>,
  gate: ToolGate,
  signal: AbortSignal,
  notify: (callId: string, text: string) => void,
) {
  const executions = new Map<string, Execution<T>>()
  const catalog = {
    tools: mode.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
    namespaces: [],
  }
  const enabledTools = mode.tools
    .map((t) => ({
      name: t.name,
      toolName: { name: t.name },
      description: t.description ?? '',
      kind: ToolKind.FUNCTION,
      signature: String(discover(catalog, 'api', [t.name])),
      inputSchemaJson: Buffer.from(JSON.stringify(t.input_schema)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const allowed = new Set(enabledTools.map((t) => t.name))
  let session: Promise<Session> | undefined
  async function invoke(tool: ToolCall, current: AbortSignal) {
    const exec = executions.get(tool.executionId)
    const name = tool.toolName?.name
    if (!exec || !name || !allowed.has(name) || tool.toolName?.namespace) throw Error('Unavailable nested tool')
    const run = exec.scope?.execute ?? ('execute' in mode ? mode.execute : undefined)
    if (!run) throw Error('No dispatcher')
    const job = gate.run(!!mode.parallelRead?.(name), async () => {
      current.throwIfAborted()
      exec.closed.signal.throwIfAborted()
      const reason = exec.interrupted()
      if (reason) throw Error(reason)
      const input = tool.inputJson ? JSON.parse(Buffer.from(tool.inputJson).toString()) : {}
      exec.nestedCalls++
      return run(name, input, current, (text, key) => exec.notices.add(text, key))
    })
    exec.pending.add(job)
    try {
      return await job
    } finally {
      exec.pending.delete(job)
    }
  }
  async function observe(
    host: Session,
    call: Call,
    exec: Execution<T>,
    executionId: string,
    args: NonNullable<ReturnType<typeof cellOptions>>,
    preempt?: AbortSignal,
  ) {
    const { client, sessionId, options } = host
    const starting = call.name === 'code_mode'
    const waitId = randomUUID()
    const maxOutputTokens = BigInt((starting ? args.max_output_tokens : args.max_tokens) ?? 10000)
    const yieldTimeMs = BigInt(args.yield_time_ms ?? (starting ? 30000 : 10000))
    const observation = starting
      ? { case: 'executionId' as const, value: executionId }
      : { case: 'waitId' as const, value: waitId }
    const early = () => {
      void client.yieldObservation({ sessionId, observation }, options).catch(() => {})
    }
    let watch: ReturnType<typeof addAbortListener> | undefined
    try {
      if (starting) {
        for await (const { event } of client.execute(
          {
            sessionId,
            executionId,
            toolCallId: call.id,
            source: args.code,
            enabledTools,
            yieldTimeMs,
            maxOutputTokens,
          },
          options,
        )) {
          if (event.case === 'started') {
            exec.cellId = event.value.cellId
            if (preempt) watch = addAbortListener(preempt, early)
          } else if (event.case === 'outcome') return event.value
        }
        throw Error('Missing execution outcome')
      }
      const request = { sessionId, cellId: exec.cellId, maxOutputTokens }
      const response = args.terminate
        ? client.terminate(request, options)
        : client.wait({ ...request, waitId, yieldTimeMs }, options)
      if (preempt && !args.terminate) watch = addAbortListener(preempt, early)
      const { state } = await response
      if (!state.value) throw Error('Missing wait outcome')
      return state.value
    } finally {
      watch?.[Symbol.dispose]()
    }
  }
  async function call(
    call: Call,
    _signal: AbortSignal,
    interrupted: () => string | undefined,
    preempt?: AbortSignal,
  ): Promise<CellResult<T>> {
    const starting = call.name === 'code_mode'
    const args = cellOptions(call)
    if (!args) return { is_error: true, content: 'Invalid cell options or JavaScript.' }
    const entry = starting ? undefined : [...executions].find(([, e]) => e.cellId === args.cell_id)
    if (!starting && !entry)
      return { is_error: true, content: 'Unknown or closed cell. Inspect prior effects before repeating work.' }
    const id = entry?.[0] ?? randomUUID()
    const exec: Execution<T> = entry?.[1] ?? {
      callId: call.id,
      nestedCalls: 0,
      closed: new AbortController(),
      scope: 'begin' in mode ? mode.begin(call.input) : undefined,
      notices: new HostNotices(),
      pending: new Set(),
      interrupted,
    }
    executions.set(id, exec)
    session ??= connectHost(
      signal,
      invoke,
      (n) => {
        const origin = executions.get(n.executionId)
        if (origin && n.text.trim()) notify(origin.callId, n.text)
      },
      (id) => executions.get(id)?.closed.abort(),
    )
    const started = performance.now()
    let result: ExecutionOutcome
    try {
      const host = await session
      result = await observe(host, call, exec, id, args, preempt)
      // The outcome and session events travel on separate streams. CellClosed
      // follows the last notification on the lease, even if the outcome won.
      if (result.outcome.case !== 'yielded' && !exec.closed.signal.aborted) {
        await once(exec.closed.signal, 'abort', {
          signal: AbortSignal.any([host.options.signal, AbortSignal.timeout(60_000)]),
        })
      }
    } catch (cause) {
      throw new CellHostError('Codex Code Mode session interrupted. Inspect pending effects before retrying.', {
        cause,
      })
    }
    const yielded = result.outcome.case === 'yielded'
    const failed = result.outcome.case === 'completed' && result.outcome.value.errorText !== undefined
    if (!yielded) {
      executions.delete(id)
      await Promise.allSettled(exec.pending)
    }
    const status = yielded
      ? 'Script running with cell ID ' + result.cellId
      : result.outcome.case === 'terminated'
        ? 'Script terminated'
        : failed
          ? 'Script failed'
          : 'Script completed'
    const text: string[] = []
    for (const { item } of result.contentItems) {
      if (item.case === 'text') text.push(item.value.text)
      else if (item.case === 'image' || item.case === 'audio') {
        const url = item.case === 'image' ? item.value.imageUrl : item.value.audioUrl
        if (!exec.scope?.media?.(item.case, url))
          text.push('The host could not attach the ' + item.case + ' output. Check the format and media limits.')
      }
    }
    const notices = exec.notices.read()
    exec.notices = new HostNotices()
    const empty = !text.length && !notices
    const output = {
      content: [
        status,
        'Wall time ' + ((performance.now() - started) / 1000).toFixed(1) + ' seconds',
        'Output:',
        ...text,
        ...(notices ? [notices.slice(1)] : []),
      ].join('\n'),
      ...(failed && { is_error: true }),
    }
    if (yielded) {
      const drained = exec.scope?.drain?.(output) ?? output
      return { ...drained, yielded, empty: empty && drained === output, nestedCalls: exec.nestedCalls }
    }
    return { ...(exec.scope?.finish(output) ?? output), nestedCalls: exec.nestedCalls }
  }
  return {
    call,
    get active() {
      return executions.size > 0
    },
    get pending() {
      return [...executions.values()].flatMap((e) => (e.cellId ? [{ id: e.cellId, callId: e.callId }] : []))
    },
    async close() {
      if (session)
        await session.then(
          (s) => s.close(),
          () => {},
        )
      for (const exec of executions.values()) exec.scope?.finish({ is_error: true, content: 'Cell closed.' })
      executions.clear()
    },
  }
}
