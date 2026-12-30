import { randomUUID } from 'node:crypto'

type Phase =
  | 'started'
  | 'workspace-queued'
  | 'workspace-ready'
  | 'workspace-lost'
  | 'checkpoint'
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
export function beginAttempt(provider: string) {
  const id = randomUUID()
  const start = Date.now()
  const events: Entry[] = []
  const trace = { id, start, provider, events }
  traces.set(id, trace)
  if (traces.size > 100) traces.delete(traces.keys().next().value!)
  let seq = 0
  let finished = false
  function record(phase: Phase, detail: Detail = {}) {
    if (finished) return
    if (events.length >= 200) events.splice(1, 1)
    events.push({ seq: ++seq, elapsedMs: Date.now() - start, phase, ...detail })
    finished = phase === 'completed' || phase === 'failed' || phase === 'interrupted'
  }
  record('started')
  return { id, record }
}

export function recentAttempts() {
  const cutoff = Date.now() - 24 * 3600000
  for (const [id, trace] of traces) if (trace.start < cutoff) traces.delete(id)
  return [...traces.values()].reverse()
}
