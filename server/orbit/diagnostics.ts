import { replayFor } from './replay.ts'
import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import { callArguments, scriptShape, type ToolFailure } from './toolDiagnostics.ts'

type Phase =
  | 'started'
  | 'workspace-queued'
  | 'workspace-ready'
  | 'workspace-lost'
  | 'checkpoint'
  | 'media-trim'
  | 'usage'
  | 'commentary'
  | 'model-wait'
  | 'model-start'
  | 'model-first-item'
  | 'tool-draft'
  | 'tool-ready'
  | 'tool-start'
  | 'script-start'
  | 'draft-activity'
  | 'frame-sent'
  | 'frame-rendered'
  | 'cell'
  | 'model'
  | 'retry'
  | 'steered'
  | 'compacted'
  | 'tool'
  | 'worker'
  | 'completed'
  | 'failed'
  | 'interrupted'
type Detail = {
  call?: number
  createdFrame?: number
  script?: number
  outline?: string
  arguments?: ReturnType<typeof callArguments>
  failure?: ToolFailure
  predictedFrames?: number
  final?: boolean
  draftKind?: 'styles' | 'illustration' | 'layout' | 'changes' | 'creating'
  toolMode?: 'code_mode_only' | 'code_mode' | 'direct' | 'unspecified'
  sourceBytes?: number
  nestedCalls?: number
  emptyFrames?: number
  exchanges?: number
  imageBytes?: number
  codeMode?: boolean
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
  durationMs?: number
  turn?: number
  clientMs?: number
  delivery?: number
  yielded?: boolean
  reason?: 'overflow' | 'window' | 'threshold' | 'background' | 'bytes'
  tokens?: number
  background?: boolean
  source?: 'direct' | 'script' | 'harness'
  tool?: string
  error?: boolean
  workspace?: 'host' | 'isolated' | 'none'
  vision?: boolean
  providerInstructions?: boolean
  search?: boolean
  changed?: number
  captured?: number
  testedFlows?: number
}
type Entry = Detail & { phase: Phase; seq: number; elapsedMs: number }
export type Attempt = { id: string; start: number; provider: string; events: Entry[] }
export const keepAttempts = 100
export const retentionMs = 24 * 3600000
const traces = new Map<string, Attempt>()
let publish: ((trace: Attempt) => void) | undefined
export function persistAttempts(save: (trace: Attempt) => void) {
  publish = save
}

// Local, bounded operational data. Never retain the steering handle, raw tool
// inputs, user/canvas identifiers, model text, paths or exceptions.
const actors = new WeakMap<object, ReturnType<typeof beginAttempt>>()
export function beginAttempt(provider: string, actor?: object) {
  const id = randomUUID()
  const start = Date.now()
  const events: Entry[] = []
  const trace = { id, start, provider, events }
  traces.set(id, trace)
  if (traces.size > keepAttempts) traces.delete(traces.keys().next().value!)
  let seq = 0
  let bytes = 2 // JSON array delimiters
  let finished = false
  let turn: number | undefined
  type Outcome = { failure?: ToolFailure; createdFrame?: number }
  const active = new Map<string, Outcome>()
  const frames = new Map<string, number>()
  // Aliases link writes, screenshots and checks inside this attempt only.
  function frame(id: unknown) {
    if (typeof id !== 'string' || !id || id.length > 100) return
    if (!frames.has(id) && frames.size < 1024) frames.set(id, frames.size + 1)
    return frames.get(id)
  }
  function record(phase: Phase, detail: Detail = {}) {
    if (finished && phase !== 'frame-rendered') return
    if (phase === 'model-start') turn = detail.turn
    const event = { seq: ++seq, elapsedMs: Date.now() - start, phase, ...detail }
    // A long sequence of large prototype checks must not inflate each
    // periodic DB snapshot. Preserve the start and most recent events.
    bytes += Buffer.byteLength(JSON.stringify(event)) + 1
    while (events.length > 1 && (events.length >= 1024 || bytes > 256 * 1024)) {
      bytes -= Buffer.byteLength(JSON.stringify(events[1])) + 1
      events.splice(1, 1)
    }
    replayFor(id)?.event('timing', event)
    events.push(event)
    publish?.(trace)
    finished ||= phase === 'completed' || phase === 'failed' || phase === 'interrupted'
    if (finished) frames.clear()
  }
  record('started')
  function script(input: unknown, tools: ReadonlySet<string>) {
    const script = seq + 1
    record('script-start', { script, turn, outline: scriptShape(input, tools) })
    return script
  }
  function tool(
    block: Anthropic.ToolUseBlockParam,
    definition: Anthropic.Tool,
    source: NonNullable<Detail['source']>,
    script?: number,
  ) {
    const start = Date.now()
    const detail = { call: seq + 1, tool: definition.name, source, script, turn }
    const result: Outcome = {}
    const recording = replayFor(id)
    recording?.event('execute', { ...detail, id: block.id, ...(source !== 'direct' && { input: block.input }) })
    active.set(block.id, result)
    record('tool-start', { ...detail, arguments: callArguments(definition, block.input, frame) })
    return (error: boolean, aborted = false, output?: unknown) => {
      recording?.event('settled', {
        call: detail.call,
        id: block.id,
        error,
        aborted,
        ...(source !== 'direct' && { output }),
      })
      active.delete(block.id)
      record('tool', {
        ...detail,
        durationMs: Date.now() - start,
        error,
        createdFrame: result.createdFrame,
        failure: error ? (result.failure ?? { stage: aborted ? 'aborted' : 'execution' }) : undefined,
      })
    }
  }
  function reject(callId: string, failure: ToolFailure) {
    const result = active.get(callId)
    if (result) result.failure = failure
  }
  function created(callId: string, frameId: string) {
    const result = active.get(callId)
    if (result) result.createdFrame = frame(frameId)
  }
  const attempt = { id, record, script, tool, reject, created }
  if (actor) actors.set(actor, attempt)
  return attempt
}

export function recentAttempts() {
  const cutoff = Date.now() - retentionMs
  for (const [id, trace] of traces) if (trace.start < cutoff) traces.delete(id)
  return [...traces.values()].reverse()
}

// A one-use receipt belongs to the room connection that was sent it. First
// visible renderer wins. Do not retain frame IDs, socket IDs or client clocks.
const receipts = new WeakMap<object, Map<string, (clientMs: number) => void>>()
let sequence = 0
export function frameDelivery(actor: object) {
  const trace = actors.get(actor)
  if (!trace) return
  const delivery = ++sequence
  const started = Date.now()
  let observed = false
  trace.record('frame-sent', { delivery })
  return (connection: object) => {
    const entries = receipts.get(connection) ?? new Map()
    if (entries.size >= 128) entries.delete(entries.keys().next().value)
    receipts.set(connection, entries)
    const receipt = randomUUID()
    entries.set(receipt, (clientMs: number) => {
      const durationMs = Date.now() - started
      if (observed || durationMs > 60000 || clientMs > durationMs + 1) return
      observed = true
      trace.record('frame-rendered', { delivery, durationMs, clientMs })
    })
    return receipt
  }
}

export function acknowledgeRender(connection: object, receipt: string, clientMs: number) {
  const entries = receipts.get(connection)
  const accept = entries?.get(receipt)
  entries?.delete(receipt)
  accept?.(clientMs)
}
