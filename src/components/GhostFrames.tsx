import { agentDisplayName } from '../lib/roleDisplayName'
import type { Presence } from '../../shared/types'
import { Fragment } from 'react'
import { requestedDrafts } from '../lib/homePrompt'
import { liveAgentFrame } from '../lib/locate'
import { Cursor } from './Cursors'
import { placeNewFrame } from '../../shared/frameFields'
import { cardPageId } from '../../shared/cardScope'
import { canvasPages, pageFrames } from '../../shared/pages'
import { agentKeyOf } from '../../shared/agentIdentity'
import { agentActivity, isActiveAgent } from '../lib/agentActivity'
import { useStore } from '../lib/store'
import { useT } from '../lib/i18n'
import { AgentIcon } from './AgentIcon'

/** Loading artboards are local overlays. A component on another page doesn't
 * fill a requested slot. Move the pointer only when the agent changes focus. */
export function GhostFrames() {
  const canvas = useStore((s) => s.canvas)
  const activePageId = useStore((s) => s.activePageId)
  const presences = useStore((s) => s.presences)
  const activeCards = useStore((s) => agentActivity(s).activeCards)
  const showCursors = useStore((s) => s.viewOptions.cursors)
  const t = useT()
  if (!canvas || !activePageId) return null
  const working = Object.values(presences).filter(isActiveAgent)
  if (!working.length) return null
  const firstPage = canvasPages(canvas)[0]!.id
  const frames = pageFrames(canvas, activePageId)
  const placement = placeNewFrame({}, frames, 0)
  let right = placement.x
  return (
    <>
      {working.map((p) => {
        const focus = frames.find((f) => f.id === p.activeFrameId)
        const task = activeCards.get(agentKeyOf(p))
        if (!task || (cardPageId(canvas, task) ?? firstPage) !== activePageId) return null
        const count = requestedDrafts(task.status)
        const delivered = frames.filter((frame) => task.frameIds?.includes(frame.id))
        const preparing = !focus && !delivered.length && (!p.activeFrameId || !frames.length)
        const pending = count ? count - delivered.length : Number(!!preparing)
        // The right-hand design can arrive first on a new canvas. Keep the
        // remaining slot in the open space instead of jumping past that frame.
        const first = delivered[0]
        const roomOnLeft = working.length === 1 && count && first && frames.every((f) => f.x >= first.width + 80)
        const ghosts = Array.from({ length: Math.min(4, pending) }, (_, index) => {
          const width = first?.width ?? 640
          const height = first?.height ?? 480
          const x = roomOnLeft && index === 0 ? 0 : right
          if (x === right) right += width + 80
          return { x, y: first?.y ?? placement.y, width, height }
        })
        const target = ghosts[0]
        if (!target) return null
        return (
          <Fragment key={p.clientId}>
            {showCursors && <PendingCursor agent={p} x={target.x + Math.min(48, target.width / 2)} y={target.y + 12} />}
            {ghosts.map((box, index) => (
              <div
                key={index}
                data-pending-frame={p.clientId}
                className="pointer-events-none absolute bg-[color-mix(in_srgb,var(--ghost-color,var(--ink-faint))_4%,transparent)] outline-offset-[-1.5px] [outline:1.5px_dashed_color-mix(in_srgb,var(--ghost-color,var(--ink-faint))_55%,transparent)]"
                style={
                  {
                    left: box.x,
                    top: box.y,
                    width: box.width,
                    height: box.height,
                    '--ghost-color': p.color,
                  } as React.CSSProperties
                }
              >
                {/* the label counter-scales against the viewport zoom, like .frame-label */}
                <div className="absolute inset-x-0 -top-[26px] flex cursor-default select-none items-center gap-2 origin-bottom-left whitespace-nowrap text-label/4.5 font-semibold [color:color-mix(in_srgb,var(--ghost-color,var(--ink-soft))_80%,var(--ink-soft))] [transform:scale(min(calc(1/var(--zoom,1)),2.4))]">
                  <AgentIcon name={p.name} brand={p.brand} size={13} color={p.color} />
                  <span className="overflow-hidden text-ellipsis">
                    {t('stage.isOnIt', { name: agentDisplayName(p.name) })}
                    {count && ` · ${roomOnLeft && index === 0 ? 1 : delivered.length + index + 1}/${count}`}
                  </span>
                </div>
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-[18px] p-8">
                  <div className="flex w-[min(60%,280px)] flex-col gap-2.5">
                    <span className="h-2.5 w-[55%] motion-safe:animate-[ghost-pulse_1.6s_ease-in-out_infinite] rounded-row bg-[color-mix(in_srgb,var(--ghost-color,var(--ink-faint))_18%,transparent)]" />
                    <span className="h-2.5 w-full motion-safe:animate-[ghost-pulse_1.6s_ease-in-out_infinite] rounded-row bg-[color-mix(in_srgb,var(--ghost-color,var(--ink-faint))_18%,transparent)] [animation-delay:0.2s]" />
                    <span className="h-2.5 w-[78%] motion-safe:animate-[ghost-pulse_1.6s_ease-in-out_infinite] rounded-row bg-[color-mix(in_srgb,var(--ghost-color,var(--ink-faint))_18%,transparent)] [animation-delay:0.4s]" />
                  </div>
                  <div className="max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-copy text-ink-soft">
                    {p.status}
                  </div>
                </div>
              </div>
            ))}
          </Fragment>
        )
      })}
    </>
  )
}

// A real pointer takes precedence. Subscribe only to this agent's cursor,
// keeping the loading artboards out of human pointer updates.
function PendingCursor({ agent, x, y }: { agent: Presence; x: number; y: number }) {
  const hasPointer = useStore((s) => !!s.cursors[agent.clientId] || !!agent.cursor || !!liveAgentFrame(agent, s))
  return hasPointer ? null : <Cursor p={agent} pos={{ x, y }} />
}
