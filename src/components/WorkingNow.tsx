import { agentDisplayName } from '../lib/roleDisplayName'
import type { StageInsets } from '../lib/viewFit'
import type { Paper } from '../lib/paper'
import { AgentTime } from './AgentTime'
import { useAgentProgress, WorkMark } from './AgentProgress'
import { useT } from '../lib/i18n'

export function EmptyPageActivity({ insets, paper }: { insets: StageInsets; paper: Paper }) {
  const { centered } = useAgentProgress()
  if (!centered) return null
  return (
    <div
      role="status"
      data-empty-page-activity={centered.key}
      className="pointer-events-none absolute grid place-items-center overflow-hidden px-5 select-none motion-safe:animate-[fade-in_240ms_ease-out]"
      style={{ ...insets, color: paper.background ? (paper.tone === 'dark' ? 'white' : 'black') : 'var(--ink)' }}
    >
      <div className="flex w-full max-w-[320px] flex-col items-center gap-4 text-center">
        <WorkMark work={centered} large />
        <span className="line-clamp-2 max-w-full text-copy font-medium wrap-anywhere opacity-80">
          {centered.status}
        </span>
      </div>
    </div>
  )
}

/** The compact placement when the top bar has no room for an activity line. */
export function WorkingNow() {
  const t = useT()
  const { compact } = useAgentProgress()
  if (!compact.length) return null
  return (
    <div
      role="status"
      className="pointer-events-none! z-30 flex max-w-[min(420px,100%)] shrink-0 flex-col items-start gap-1.5 self-start phone:absolute phone:inset-x-2 phone:bottom-[calc(56px+env(safe-area-inset-bottom))] phone:max-h-[40%] phone:max-w-none phone:overflow-y-auto phone:overscroll-contain phone:p-1"
    >
      {compact.map((work) => {
        const p = work.presence
        return (
          <div
            key={work.key}
            data-compact-activity={work.key}
            className="flex min-h-9 max-w-full min-w-0 shrink-0 items-center gap-2 rounded-full bg-surface py-1 pr-3 pl-1.5 text-label text-ink-soft shadow-ring motion-safe:animate-[chip-in_0.2s_ease]"
            title={`${agentDisplayName(work.name)}${p?.owner ? ` (${t('canvas.agentOf', { owner: p.owner })})` : ''} ${work.status}`}
          >
            {p?.kind === 'user' ? (
              <span className="ml-1 size-2 flex-none rounded-full" style={{ background: p.color }} />
            ) : (
              <WorkMark work={work} />
            )}
            {work.name && (
              <b className="max-w-[35%] flex-none truncate font-medium text-ink">{agentDisplayName(work.name)}</b>
            )}
            <span className="line-clamp-2 min-w-0 wrap-anywhere">{work.status}</span>
            {p?.kind === 'agent' && <AgentTime agent={p} />}
          </div>
        )
      })}
    </div>
  )
}
