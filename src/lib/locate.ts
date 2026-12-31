import { agentKeyOf, isAgentsTask, taskAgentKey } from '../../shared/agentIdentity'
import type { AgentTask, Presence } from '../../shared/types'
import { agentPresence, isWorkingTask } from './agentActivity'
import type { State } from './store'

type Scene = Pick<State, 'canvas' | 'streams'>

/** Cursor, Follow and task links agree on a live agent's focus. A stream
 * can arrive before the corresponding presence. */
export function liveAgentFrame(
  agent: Pick<Presence, 'name' | 'agentKey' | 'activeFrameId' | 'draftFrameIds' | 'loadingFrame'>,
  { canvas, streams }: Scene,
) {
  if (!canvas) return
  // A committed reservation has an actual location. Stay on the first
  // pending frame through a batch until more specific focus arrives.
  const target = agent.loadingFrame?.frameId ?? agent.activeFrameId ?? agent.draftFrameIds?.[0]
  if (target) return canvas.frames.find((f) => f.id === target)
  if (agent.activeFrameId === null) return
  const key = agentKeyOf(agent)
  const stream = Object.entries(streams).find(([, actor]) => agentKeyOf(actor) === key)
  if (stream) return canvas.frames.find((f) => f.id === stream[0])
}

function lastTouched(task: AgentTask, { canvas }: Scene) {
  if (!canvas || !task.frameIds) return
  for (let i = task.frameIds.length - 1; i >= 0; i--) {
    const id = task.frameIds[i]
    if (canvas.frames.some((f) => f.id === id)) return id
  }
}

/** A task stays linked to its own work after the agent moves on. Only an
 * active task with no surviving edits can follow the agent's live focus. */
export function taskFrameId(task: AgentTask, s: Pick<State, 'canvas' | 'streams' | 'presences'>) {
  const touched = lastTouched(task, s)
  if (touched || !isWorkingTask(task)) return touched
  const agent = agentPresence(s, taskAgentKey(task))
  return liveAgentFrame(agent ?? { name: task.agentName, agentKey: task.agentKey }, s)?.id
}

/** Follow prefers live focus, then the last surviving frame on the newest
 * task with edits. People are at their cursor or the frame they picked. */
export function locatePresence(
  p: Presence,
  s: State,
): { frameId: string } | { point: { x: number; y: number } } | undefined {
  if (p.kind === 'user') {
    const cursor = s.cursors[p.clientId] ?? p.cursor
    if (cursor) return { point: cursor }
    const picked = p.activeFrameId
    return picked && s.canvas?.frames.some((f) => f.id === picked) ? { frameId: picked } : undefined
  }

  const live = liveAgentFrame(p, s)
  if (live) return { frameId: live.id }
  const task = s.tasks.find((t) => isAgentsTask(t, p) && t.frameIds?.length)
  const frameId = task && lastTouched(task, s)
  return frameId ? { frameId } : undefined
}
