import type { Actor, AgentTask, OrbitActivity, TaskFeedback } from '../../shared/types.ts'

// The actor object belongs to a single resident run. Other runs can use the
// same display name, including on another canvas.
const listeners = new WeakMap<Actor, (status: string, frameId?: string) => void>()
export function recordStatus(actor: Actor, status: string, frameId?: string) {
  listeners.get(actor)?.(status, frameId)
}

// Task/feedback room snapshots carry the same ordered window as live updates.
// Replacing the whole window also repairs gaps on reconnect without appending
// duplicates or requiring an independent client cursor.
export function trackActivity(actor: Actor, work: AgentTask | TaskFeedback, publish: () => void) {
  let seq = work.orbitActivity?.at(-1)?.seq ?? 0
  const archive = () => {
    if (work.orbitActivity) work.orbitActivity = work.orbitActivity.map((e) => ({ ...e, previous: true }))
  }
  archive()
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  const post = () => {
    timer = undefined
    if (!closed) publish()
  }
  const record = (kind: OrbitActivity['kind'], raw: string, replace?: number, frameId?: string) => {
    // PostgreSQL JSON rejects NUL and unpaired surrogates, including
    // emoji split at the length limit.
    const text = raw
      .replaceAll('\0', '')
      .trim()
      .slice(0, 1600)
      .replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
    if (closed || !text) return
    const events = work.orbitActivity?.slice() ?? []
    const index = events.findIndex((e) => e.seq === replace)
    const last = events.at(-1)
    if (index >= 0 && events[index]!.text === text) return replace
    if (index >= 0) events[index] = { seq: replace!, kind, text }
    else if (last?.text === text && last.kind === kind && !last.previous && last.frameId === frameId) return last.seq
    else events.push({ seq: ++seq, kind, text, ...(frameId && { frameId }) })
    let chars = events.reduce((sum, e) => sum + e.text.length, 0)
    while (events.length > 20 || chars > 6000) chars -= events.shift()!.text.length
    work.orbitActivity = events
    // Coalesce token bursts. A synchronous join always sees the latest text.
    timer ??= setTimeout(post, 180)
    return index >= 0 ? replace : seq
  }
  listeners.set(actor, (text, frameId) => record('status', text, undefined, frameId))
  return {
    archive,
    turn(signal: AbortSignal) {
      const ids = new Map<string, number>()
      return (id: string, text: string) => {
        if (signal.aborted || closed) return
        const n = record('commentary', text, ids.get(id))
        if (n !== undefined) ids.set(id, n)
      }
    },
    close() {
      closed = true
      listeners.delete(actor)
      clearTimeout(timer)
    },
  }
}
