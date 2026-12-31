import { wireComponent } from '../../shared/components.ts'
import type { Call, ToolInputObserver } from '../../packages/orbit/index.ts'
import { agentKeyOf } from '../../shared/agentIdentity.ts'
import type { Actor, AgentFocus, AgentTask, Canvas, Presence, ServerMessage, TaskFeedback } from '../../shared/types.ts'
import { frameMeta, htmlLoaded } from '../frameHtml.ts'

// The private side channel is deliberately separate from recentAttempts and its
// admin endpoint. Only an opted-in run installs a recorder.
const active = new Map<string, ReturnType<typeof recordRun>>()
const pending = new Set<Promise<void>>()
const limit = 128 * 1024 * 1024

export function replayFor(id?: string) {
  return id ? active.get(id) : undefined
}

export function recordBroadcast(canvasId: string, message: ServerMessage) {
  for (const run of active.values()) if (run.canvasId === canvasId) run.room(message)
}

// Non-draft presence inputs let offline playback run the current draft parser
// and handoff logic again, instead of always playing the old predictions.
export function recordTouch(
  canvasId: string,
  key: string,
  frameId?: string | null,
  status?: string | null,
  focus?: AgentFocus,
  reserve?: string,
  operation?: string,
) {
  for (const run of active.values())
    if (run.canvasId === canvasId && key === run.key) run.event('touch', { frameId, status, focus, reserve, operation })
}

export async function flushReplays() {
  for (const run of active.values()) run.flush()
  await Promise.all(pending)
}

export interface ReplaySeed {
  canvas: Canvas
  actor: Actor
  placement?: { pageId: string; near?: { x: number; y: number } }
  presences: Presence[]
  tasks: AgentTask[]
  feedback: TaskFeedback[]
  userId: string
  provider: string
}

export function recordRun(attempt: string, seed: ReplaySeed, save: (part: number, events: string) => Promise<void>) {
  const { canvas, actor, presences, tasks, feedback, userId, placement, provider } = seed
  const { id: canvasId, name, pages, tokens, tokenThemes, createdAt, updatedAt } = canvas
  const key = agentKeyOf(actor)
  const client = 'agent:' + key
  const started = Date.now()
  const origin = performance.now()
  let part = 0
  let size = 0
  let total = 0
  let queue: string[] = []
  let writing = Promise.resolve()
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let stream = 0
  const admitted = new Set<string>()

  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!queue.length) return
    const index = part++
    const batch = queue
    queue = []
    size = 0
    const next = writing
      .then(() => save(index, '[' + batch.join(',') + ']'))
      .catch(() => {
        // A missing part must never be mistaken for an uneventful interval.
        stopped = true
        console.warn('[orbit] private replay write failed', attempt, index)
      })
    pending.add(next)
    void next.then(() => pending.delete(next))
    writing = next
  }

  function event(kind: string, data?: unknown) {
    if (stopped) return
    const t = Math.round(performance.now() - origin)
    try {
      // Snapshot now. Presence, task and frame objects mutate between broadcasts.
      const line = JSON.stringify({ t, kind, data }, (field, value) => (field === 'orbitAttempt' ? undefined : value))
      const bytes = Buffer.byteLength(line)
      if (total + bytes > limit) throw new RangeError()
      total += bytes
      queue.push(line)
      size += bytes
      if (size >= 256 * 1024) flush()
      else timer ??= setTimeout(flush, 1000).unref()
    } catch {
      stopped = true
      queue.push(JSON.stringify({ t, kind: 'incomplete' }))
      flush()
      console.warn('[orbit] private replay incomplete', attempt)
    }
  }

  function room(msg: ServerMessage) {
    switch (msg.type) {
      case 'presence:join':
        if (msg.presence.clientId !== client) return
        break
      case 'presence:leave':
      case 'editing':
      case 'status':
        if (msg.clientId !== client) return
        break
      case 'task':
        if (
          !tasks.some((t) => t.id === msg.task.id) &&
          (msg.task.queuedBy || (msg.task.agentKey ?? msg.task.agentName) !== key)
        )
          return
        break
      case 'feedback':
        if (!feedback.some((f) => f.id === msg.feedback.id)) return
        break
      case 'frame:created':
      case 'frame:updated':
      case 'frame:deleted':
      case 'frame:streaming':
      case 'component':
      case 'tokens':
      case 'canvas:pages':
      case 'canvas:renamed':
        if (msg.actor.kind !== 'agent' || agentKeyOf(msg.actor) !== key) return
        break
      default:
        return
    }
    event('room', msg)
  }

  // Observe the provider's original chunk boundaries, including abandoned
  // drafts, independent of today's parser, sampling and input-size limits.
  function observe(tool: string, turn: number, target?: ToolInputObserver): ToolInputObserver {
    const id = ++stream
    event('input', { id, tool, turn })
    return {
      push(delta) {
        event('delta', { id, delta })
        target?.push(delta)
      },
      complete(input) {
        event('complete', { id, input })
        target?.complete?.(input)
      },
      dispose(callId) {
        event('dispose', { id, callId })
        target?.dispose(callId)
      },
    }
  }

  const run = {
    canvasId,
    key,
    event,
    room,
    observe,
    flush,
    admit(calls: Call[]) {
      for (const call of calls)
        if (!admitted.has(call.id)) {
          admitted.add(call.id)
          const { type, id, name, input } = call
          event('call', { type, id, name, input })
        }
    },
    close() {
      active.delete(attempt)
      event('end')
      stopped = true
      flush()
      return writing
    },
  }
  const cold: string[] = []
  const frames = canvas.frames.map((frame) => {
    if (htmlLoaded(frame)) return frame
    cold.push(frame.id)
    return { ...frameMeta(frame), html: '' }
  })
  event('start', {
    version: 1,
    attempt,
    started,
    provider,
    userId,
    actor,
    placement,
    cold,
    init: {
      type: 'init',
      canvas: {
        id: canvasId,
        name,
        pages,
        tokens,
        tokenThemes,
        components: canvas.components?.map(wireComponent),
        createdAt,
        updatedAt,
        frames,
        role: 'edit',
      },
      tasks,
      feedback,
      presences: presences.filter((p) => p.clientId === client),
      activity: [],
      comments: [],
      decisions: [],
      proposals: [],
      selfColor: '#5871bf',
      serverBuild: 'dev',
    },
  })
  flush()
  active.set(attempt, run)
  return run
}
