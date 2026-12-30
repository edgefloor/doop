import { agentDisplayName } from '../lib/roleDisplayName'
import { useMemo } from 'react'
import { useStore, type State } from '../lib/store'
import { agentKeyOf } from '../../shared/agentIdentity'
import { cardPageId } from '../../shared/cardScope'
import { canvasPages, framePageId } from '../../shared/pages'
import { agentActivity, isActiveAgent } from '../lib/agentActivity'
import type { StageInsets } from '../lib/viewFit'
import type { Paper } from '../lib/paper'
import { AgentTime } from './AgentTime'
import { DotMatrix } from './ui/dot-matrix'
import { AgentIcon } from './AgentIcon'
import { OrbitMark } from './OrbitMark'
import { useT } from '../lib/i18n'

// An agent can be reading, answering a question or working on another page.
// Only the live status belongs here. Artboards and cursors need real targets.
function emptyPageAgent(s: State) {
  const { canvas, activePageId } = s
  const { activeCards } = agentActivity(s)
  if (!canvas || !activePageId || !activeCards.size) return
  if (canvas.frames.some((f) => framePageId(canvas, f) === activePageId)) return
  return Object.values(s.presences).find((p) => {
    if (!isActiveAgent(p)) return false
    const task = activeCards.get(agentKeyOf(p))
    return task && (cardPageId(canvas, task) ?? canvasPages(canvas)[0]!.id) === activePageId
  })
}

export function EmptyPageActivity({ insets, paper }: { insets: StageInsets; paper: Paper }) {
  const agent = useStore(emptyPageAgent)
  if (!agent) return null
  return (
    <div
      data-empty-page-activity={agent.clientId}
      className="pointer-events-none absolute grid place-items-center overflow-hidden px-5 select-none motion-safe:animate-[fade-in_240ms_ease-out]"
      style={{ ...insets, color: paper.background ? (paper.tone === 'dark' ? 'white' : 'black') : 'var(--ink)' }}
    >
      <div className="flex w-full max-w-[320px] flex-col items-center gap-4 text-center">
        {!agent.brand && agentDisplayName(agent.name) === 'Orbit' ? (
          <OrbitMark active size={84} />
        ) : (
          <AgentIcon name={agent.name} brand={agent.brand} size={36} />
        )}
        <span className="line-clamp-2 max-w-full text-copy font-medium wrap-anywhere opacity-80">{agent.status}</span>
      </div>
    </div>
  )
}

/** Short agent updates share the notification column on desktop and
 *  sit just above the drawing tools on phones. */
export function WorkingNow() {
  /* select the stable records and derive here: a selector returning a fresh
     array would re-render this on every store tick, pans included */
  const t = useT()
  const presences = useStore((s) => s.presences)
  const centered = useStore(emptyPageAgent)
  const working = useMemo(
    () => Object.values(presences).filter((p) => p.status && p !== centered),
    [presences, centered],
  )
  if (working.length === 0) return null
  return (
    <div className="pointer-events-none! z-30 flex max-w-[min(420px,100%)] shrink-0 flex-col items-start gap-1.5 self-start phone:absolute phone:inset-x-2 phone:bottom-[calc(56px+env(safe-area-inset-bottom))] phone:max-h-[40%] phone:max-w-none phone:overflow-y-auto phone:overscroll-contain phone:p-1">
      {working.map((p) => (
        <div
          key={p.clientId}
          className="pointer-events-auto flex h-7 max-w-full min-w-0 shrink-0 animate-[chip-in_0.2s_ease] items-center gap-2 rounded-control bg-surface pr-2.5 pl-2 text-label text-ink-soft shadow-ring"
          title={`${agentDisplayName(p.name)}${p.owner ? ` (${t('canvas.agentOf', { owner: p.owner })})` : ''}: ${p.status}`}
        >
          {p.kind === 'agent' ? (
            <span className="grid size-[13px] flex-none place-items-center">
              <AgentIcon name={p.name} brand={p.brand} size={13} />
            </span>
          ) : (
            <span className="size-2 flex-none rounded-full" style={{ background: p.color }} />
          )}
          <b className="max-w-[45%] flex-none truncate font-medium text-ink">{agentDisplayName(p.name)}</b>
          <span className="truncate">{p.status}</span>
          {p.kind === 'agent' && <AgentTime agent={p} />}
          {p.kind === 'agent' && <DotMatrix />}
        </div>
      ))}
    </div>
  )
}
