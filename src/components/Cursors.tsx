import { peerDisplayName } from '../lib/roleDisplayName'
import type { Presence } from '../../shared/types'
import { frameWorldPoint } from '../../shared/frameRotation'
import { framePageId } from '../../shared/pages'
import { agentKeyOf } from '../../shared/agentIdentity'
import { liveAgentFrame } from '../lib/locate'
import { memo } from 'react'
import { useStore } from '../lib/store'
import { getIdentity } from '../lib/identity'
import { AgentIcon } from './AgentIcon'

/* Smooth only the peer's movement. The arrow and name must counter-scale
   immediately with --zoom, without a React render. */
export const Cursors = memo(function Cursors() {
  const cursors = useStore((s) => s.cursors)
  const presences = useStore((s) => s.presences)
  const peerViewports = useStore((s) => s.peerViewports)
  const activePageId = useStore((s) => s.activePageId)
  const me = getIdentity().clientId

  return (
    <>
      {Object.values(presences).map((p) => {
        const { clientId } = p
        if (clientId === me) return null
        const pos = cursors[clientId] ?? p.cursor
        const pageId = peerViewports[clientId]?.pageId
        if (pageId && pageId !== activePageId) return null
        if (!pos) return p.kind === 'agent' ? <AgentCursor key={clientId} agent={p} /> : null
        return <Cursor key={clientId} p={p} pos={pos} />
      })}
    </>
  )
})

/** Agents without a pointer report the frame being edited. During a
 * stream the local renderer can narrow it down to the last changed element. */
const AgentCursor = memo(function AgentCursor({ agent }: { agent: Presence }) {
  const frame = useStore((s) => liveAgentFrame(agent, s))
  const onPage = useStore((s) => !!frame && !!s.canvas && framePageId(s.canvas, frame) === s.activePageId)
  const stream = useStore((s) => (frame ? s.streams[frame.id] : undefined))
  if (!frame || !onPage || frame.hidden) return null
  const own = stream && agentKeyOf(stream) === agentKeyOf(agent)
  // Connected agents can edit without announcing a status. Resident roles
  // can keep their last frame after their status clears at the end of a run.
  if (!agent.status && !own && !agent.agentKey) return null
  const point = own && stream.point
  const pos = frameWorldPoint(point || { x: Math.min(48, frame.width / 2), y: Math.min(12, frame.height / 2) }, frame)
  return <Cursor p={agent} pos={pos} />
})

export function Cursor({ p, pos }: { p: Presence; pos: { x: number; y: number } }) {
  return (
    <div
      data-agent-cursor={p.kind === 'agent' ? p.clientId : undefined}
      className={
        p.kind === 'agent'
          ? 'pointer-events-none absolute z-30 origin-top-left motion-safe:[transition:translate_0.32s_ease-out]'
          : 'pointer-events-none absolute z-30 origin-top-left [transition:translate_0.06s_linear]'
      }
      style={{ translate: `${pos.x}px ${pos.y}px`, scale: 'calc(1 / var(--zoom, 1))' }}
    >
      <svg width="18" height="20" viewBox="0 0 18 20">
        <path
          d="M1 1 L16 8.5 L9 10.5 L6.5 18 Z"
          fill={p.color}
          stroke="#fff"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className="absolute left-3.5 top-4 whitespace-nowrap rounded-flag px-2 py-[3px] text-caption font-medium text-white"
        style={{ background: p.color }}
      >
        {p.kind === 'agent' && (
          <>
            <AgentIcon name={p.name} brand={p.brand} size={9} color="#fff" />{' '}
          </>
        )}
        {peerDisplayName(p)}
      </span>
    </div>
  )
}
