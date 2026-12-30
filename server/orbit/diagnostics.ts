import { randomUUID } from 'node:crypto'

type Phase =
  | 'started'
  | 'workspace-queued'
  | 'workspace-ready'
  | 'workspace-lost'
  | 'checkpoint'
  | 'model-start'
  | 'model-first-item'
  | 'tool-draft'
  | 'tool-ready'
  | 'tool-start'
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
  verified?: number
}
type Entry = Detail & { phase: Phase; seq: number; elapsedMs: number }
const traces = new Map<string, { id: string; start: number; provider: string; events: Entry[] }>()

// Local, bounded operational data. Never retain the steering handle, tool
// arguments, user/canvas identifiers, model text, paths or exceptions.
const actors = new WeakMap<object, ReturnType<typeof beginAttempt>>()
export function beginAttempt(provider: string, actor?: object) {
  const id = randomUUID()
  const start = Date.now()
  const events: Entry[] = []
  const trace = { id, start, provider, events }
  traces.set(id, trace)
  if (traces.size > 100) traces.delete(traces.keys().next().value!)
  let seq = 0
  let finished = false
  function record(phase: Phase, detail: Detail = {}) {
    if (finished && phase !== 'frame-rendered') return
    if (events.length >= 1024) events.splice(1, 1)
    events.push({ seq: ++seq, elapsedMs: Date.now() - start, phase, ...detail })
    finished ||= phase === 'completed' || phase === 'failed' || phase === 'interrupted'
  }
  record('started')
  const attempt = { id, record }
  if (actor) actors.set(actor, attempt)
  return attempt
}

export function recentAttempts() {
  const cutoff = Date.now() - 24 * 3600000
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
