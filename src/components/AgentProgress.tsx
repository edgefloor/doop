import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { agentKeyOf } from '../../shared/agentIdentity'
import { agentDisplayName } from '../../shared/agents'
import { cardPageId } from '../../shared/cardScope'
import { canvasPages, framePageId } from '../../shared/pages'
import type { AgentTask, Presence, TaskFeedback } from '../../shared/types'
import { chatTurns, type ChatTurn } from '../lib/agentChat'
import { authClient } from '../lib/auth'
import { useStore } from '../lib/store'
import { useT, type Translate } from '../lib/i18n'
import { AgentIcon } from './AgentIcon'
import { ClockIcon } from './ui/icons'

type Work = {
  key: string
  name: string
  status: string
  active: boolean
  presence?: Presence
  task?: AgentTask
}

// A detached chat panel and the canvas can read the same immutable
// conversation snapshot. Cursor updates never rebuild the chat history.
type Conversation = { tasks: AgentTask[]; feedback: TaskFeedback[]; turns: ChatTurn[]; userId?: string }
const conversations = new WeakMap<AgentTask[], Conversation>()
export function useConversation() {
  const userId = authClient.useSession().data?.user.id
  const tasks = useStore((s) => s.tasks)
  const feedback = useStore((s) => s.feedback)
  return useMemo(() => {
    const cached = conversations.get(tasks)
    if (cached && cached.feedback === feedback && cached.userId === userId) return cached
    const conversation = { tasks, feedback, userId, turns: chatTurns(tasks, feedback, userId) }
    conversations.set(tasks, conversation)
    return conversation
  }, [tasks, feedback, userId])
}

const Progress = createContext<{ centered?: Work; compact: Work[] }>({ compact: [] })
export const useAgentProgress = () => useContext(Progress)

export function turnStatus(turn: ChatTurn, presence: Presence | undefined, connected: boolean, t: Translate) {
  if (!connected) return t('panels.chatReconnecting')
  if (turn.state === 'queued') return t('panels.chatQueued')
  // A connected agent can explicitly clear a completed operation. History
  // is a fallback only until the live presence arrives.
  if (presence) return presence.status || t('panels.chatWorking')
  const last = turn.activity?.at(-1)
  return (last?.kind === 'status' && !last.previous && last.text) || t('panels.chatWorking')
}

// The conversation owns the lifetime of a request, including replies. A
// presence supplies live detail and may arrive either side of the claim.
// Never turn a queued request into a collaborator or expose its prompt.
export function AgentProgress({ children }: { children: ReactNode }) {
  const t = useT()
  const { tasks, turns: history } = useConversation()
  const presences = useStore((s) => s.presences)
  const connected = useStore((s) => s.connected)
  const turns = useMemo(() => {
    const running: ChatTurn[] = []
    const waiting: ChatTurn[] = []
    for (let i = history.length - 1; i >= 0; i--) {
      const turn = history[i]!
      if (turn.state === 'working') running.push(turn)
      else if (turn.state === 'queued') waiting.push(turn)
    }
    return [...running, ...waiting]
  }, [history])
  const work = useMemo(() => {
    const people = Object.values(presences)
    const agents = new Map(people.filter((p) => p.kind === 'agent').map((p) => [agentKeyOf(p), p]))
    const items = new Map<string, Work>()
    // New prompts can queue behind a running turn for the same role.
    // They must not replace the live turn while presence is reconnecting.
    for (const turn of turns) {
      const queued = turn.state === 'queued'
      const name = turn.agentName || turn.queuedFor || ''
      const key = turn.agentKey || name || turn.id
      if (items.has(key) || (queued && agents.get(key)?.status)) continue
      const presence = queued ? undefined : agents.get(key)
      items.set(key, {
        key,
        name,
        presence,
        active: connected && !queued,
        task: turn.card ?? tasks.find((task) => task.id === turn.taskId),
        status: turnStatus(turn, presence, connected, t),
      })
    }
    for (const p of people) {
      if (!p.status) continue
      const key = p.kind === 'agent' ? agentKeyOf(p) : p.clientId
      if (!items.has(key)) items.set(key, { key, presence: p, name: p.name, status: p.status, active: true })
    }
    return [...items.values()]
  }, [turns, tasks, presences, connected, t])
  // A page can host one large mark while it has no artwork. Geometry,
  // panning, selection and chat visibility never create work of their own.
  const centered = useStore(({ canvas, activePageId }) => {
    if (!canvas || !activePageId || !work.length) return
    if (canvas.frames.some((f) => !f.hidden && framePageId(canvas, f) === activePageId)) return
    if (Object.values(presences).some((p) => p.upcomingFrames?.some((b) => b.pageId === activePageId))) return
    return work.find(({ task }) => {
      if (!task) return false
      const page = cardPageId(canvas, task)
      if (!page && (task.scope || task.context?.viewingPageId)) return false
      return (page ?? canvasPages(canvas)[0]?.id) === activePageId
    })
  })
  const value = useMemo(() => ({ centered, compact: work.filter((w) => w !== centered) }), [centered, work])
  return <Progress.Provider value={value}>{children}</Progress.Provider>
}

export function WorkMark({ work, large = false }: { work: Work; large?: boolean }) {
  const { name, active, presence } = work
  if (!name) return <ClockIcon className={large ? 'size-9' : 'size-4'} />
  const orbit = !presence?.brand && agentDisplayName(name) === 'Orbit'
  return (
    <AgentIcon name={name} brand={presence?.brand} active={active} size={orbit ? (large ? 84 : 24) : large ? 36 : 16} />
  )
}
