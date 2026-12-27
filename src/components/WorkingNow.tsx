import { agentDisplayName } from '../lib/roleDisplayName'
import { useMemo } from 'react'
import { useStore } from '../lib/store'
import { AgentIcon } from './AgentIcon'
import { useT } from '../lib/i18n'

/** Short agent updates share the notification column on desktop and
 *  sit just above the drawing tools on phones. */
export function WorkingNow() {
  /* select the stable records and derive here: a selector returning a fresh
     array would re-render this on every store tick, pans included */
  const t = useT()
  const presences = useStore((s) => s.presences)
  const streams = useStore((s) => s.streams)
  const working = useMemo(() => Object.values(presences).filter((p) => p.status), [presences])
  const streaming = useMemo(() => new Set(Object.values(streams).map((s) => s.name)), [streams])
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
          {streaming.has(p.name) && (
            <span className="size-1.5 flex-none animate-[status-pulse_1.6s_ease-in-out_infinite] rounded-full bg-success" />
          )}
        </div>
      ))}
    </div>
  )
}
