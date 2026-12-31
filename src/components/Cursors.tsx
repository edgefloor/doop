import { peerDisplayName } from '../lib/roleDisplayName'
import type { AgentFocus, Presence } from '../../shared/types'
import { frameWorldPoint } from '../../shared/frameRotation'
import { framePageId } from '../../shared/pages'
import { onFrameDocument, requestFrame } from '../lib/frameBridge'
import { liveAgentFrame } from '../lib/locate'
import { memo, useState, useEffect } from 'react'
import { useStore } from '../lib/store'
import { getIdentity } from '../lib/identity'
import { useAgentProgress } from './AgentProgress'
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

/** The room supplies the target. For a source edit only the live iframe
 * knows where that exact element lays out, just as for a comment pin. */
const AgentCursor = memo(function AgentCursor({ agent }: { agent: Presence }) {
  const frame = useStore((s) => {
    const f = liveAgentFrame(agent, s)
    return f && !f.hidden && s.canvas && framePageId(s.canvas, f) === s.activePageId ? f : undefined
  })
  const pending = useStore((s) => !!frame && s.pendingFrames[frame.id])
  const focus =
    frame &&
    agent.activeFrameId === frame.id &&
    agent.focus?.updatedAt === frame.updatedAt &&
    (agent.focus.rendered ?? 0) === (frame.rendered ?? 0)
      ? agent.focus
      : undefined
  const [hit, setHit] = useState<{ focus: AgentFocus; x: number; y: number }>()
  const frameId = frame?.id
  const html = frame?.html
  useEffect(() => {
    if (!frameId || !html || pending || focus?.kind !== 'element') return
    let current = true
    const off = onFrameDocument(frameId, html, () => {
      void requestFrame(frameId, 'tondo:locate', { selector: focus.selector }).then((reply) => {
        if (!current || !reply?.rect) return
        const { x, y, width, height } = reply.rect
        if (width > 0 && height > 0) setHit({ focus, x: x + width / 2, y: y + height / 2 })
      })
    })
    return () => {
      current = false
      off()
    }
  }, [frameId, html, pending, focus])
  if (!frame) return null
  const target = focus?.kind === 'read' ? focus.point : hit?.focus === focus ? hit : undefined
  const point =
    target && target.x >= 0 && target.x <= frame.width && target.y >= 0 && target.y <= frame.height
      ? target
      : agent.draftFrameIds?.includes(frame.id)
        ? { x: frame.width * 0.15, y: frame.height * 0.15 }
        : { x: frame.width / 2, y: frame.height / 2 }
  return <Cursor p={agent} pos={frameWorldPoint(point, frame)} />
})

function Cursor({ p, pos }: { p: Presence; pos: { x: number; y: number } }) {
  const { compact } = useAgentProgress()
  const showStatus = p.kind === 'agent' && p.status && !compact.some((work) => work.presence?.clientId === p.clientId)
  return (
    <div
      data-agent-cursor={p.kind === 'agent' ? p.clientId : undefined}
      className={
        p.kind === 'agent'
          ? 'pointer-events-none absolute z-30 origin-top-left motion-safe:[transition:translate_0.2s_ease-out]'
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
        {showStatus && <span className="block max-w-48 truncate font-normal">{p.status}</span>}
      </span>
    </div>
  )
}
