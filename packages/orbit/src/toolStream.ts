import { isDeepStrictEqual } from 'node:util'
import { isInterruptedModelTurn } from '../../model/stream.ts'
import { ToolGate } from './batch.ts'
import type { AgentOptions, Block, Call, ToolOutput, Turn } from './loop.ts'

// One response owns its admitted items. Retry is safe up to the first
// admission. After that, the next request must include the settled results.
export function toolStream<T>(
  options: AgentOptions<T>,
  signal: AbortSignal,
  seen: Set<string>,
  execute: (call: Call, prefix: Call[]) => Promise<ToolOutput<T>>,
) {
  const results = new Map<string, Promise<ToolOutput<T>>>()
  const calls: Call[] = []
  const gate = new ToolGate()
  let prefix: Block[] = []
  let admission = Promise.resolve()
  let failure: unknown

  function onToolCall(call: Call, content: Block[]) {
    if (options.bufferTools || signal.aborted) return
    if (!call.id || seen.has(call.id) || results.has(call.id)) throw new Error('Duplicate or missing tool call ID')
    const batch = [...calls, call]
    if (
      !isDeepStrictEqual(
        batch,
        content.filter((b) => b.type === 'tool_use'),
      )
    )
      throw new Error('Invalid tool call prefix')
    calls.push(call)
    prefix = content
    // Persist admissions in order. Never let a later write jump a read or
    // start after a fatal handler failure.
    admission = admission.then(() => options.beforeTools?.(batch))
    const result = admission.then(() =>
      gate.run(!!options.parallelRead?.(call), async () => {
        if (failure) return { is_error: true, content: 'Skipped after an earlier tool failed.' }
        try {
          return await execute(call, batch)
        } catch (error) {
          failure = error
          return { is_error: true, content: 'Tool failed. Inspect its effects before retrying.' }
        }
      }),
    )
    results.set(call.id, result)
    void result.catch(() => {}) // observed by drain even after a disconnect
  }

  async function sample(model: (observe?: AgentOptions<T>['observeToolInput']) => Promise<Turn>): Promise<Turn> {
    // Each attempt owns its observers, including when a provider disconnects
    // mid-item or a steering signal arrives. Observation cannot fail a turn.
    const active = new Set<() => void>()
    let closed = false
    function close() {
      closed = true
      for (const dispose of active) dispose()
    }
    function observe(name: string, turn: number) {
      if (closed || signal.aborted) return
      try {
        const observer = options.observeToolInput?.(name, turn)
        if (!observer) return
        let completedId: string | undefined
        const dispose = () => {
          if (!active.delete(dispose)) return
          try {
            observer.dispose(completedId)
          } catch {
            /* advisory only */
          }
        }
        active.add(dispose)
        let ended = false
        function observeInput(update: () => void) {
          if (ended || !active.has(dispose)) return
          try {
            update()
          } catch {
            dispose()
          }
        }
        return {
          push: (delta: string) => observeInput(() => observer.push(delta)),
          complete: (input: string) => observeInput(() => observer.complete?.(input)),
          dispose(callId?: string) {
            if (ended) return
            ended = true
            completedId = callId
            // Only a call admitted by onToolCall may keep its preview while
            // queued or executing. Never wait for an unconfirmed draft.
            const pending = callId && results.get(callId)
            if (pending) void pending.then(dispose, dispose)
            else dispose()
          },
        }
      } catch {
        return
      }
    }
    if (options.observeToolInput) signal.addEventListener('abort', close, { once: true })
    let response: Turn
    let settled: PromiseSettledResult<ToolOutput<T>>[]
    try {
      try {
        response = await model(options.observeToolInput && observe)
      } catch (error) {
        if (!calls.length) throw error
        if (!signal.aborted && !isInterruptedModelTurn(error)) failure ??= error
        response = { content: prefix, stop_reason: 'tool_use' }
      }
      if (!calls.length) return response
      settled = await Promise.allSettled(results.values())
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
    const rejected = settled.find((r) => r.status === 'rejected')
    if (rejected) {
      failure ??= rejected.reason
      for (const [index, r] of settled.entries())
        if (r.status === 'rejected')
          results.set(calls[index]!.id, Promise.resolve({ is_error: true, content: 'Tool admission failed.' }))
    }
    const returned = response.content.filter((b) => b.type === 'tool_use')
    if (
      response.stop_reason !== 'tool_use' ||
      !isDeepStrictEqual(calls, returned.slice(0, calls.length)) ||
      new Set(returned.map((c) => c.id)).size !== returned.length ||
      returned.some((c) => !c.id || seen.has(c.id))
    ) {
      failure ??= new Error('Provider changed a completed call')
    }
    return failure ? { content: prefix, stop_reason: 'tool_use' } : response
  }
  return {
    onToolCall,
    sample,
    results,
    get failure() {
      return failure
    },
  }
}
