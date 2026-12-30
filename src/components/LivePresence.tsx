import { peerDisplayName } from '../lib/roleDisplayName'
import { useEffect, useState } from 'react'
import type { Presence } from '../../shared/types'
import { BarPill } from './TopBar'
import { isActiveAgent } from '../lib/agentActivity'
import { PeerAvatars, PresenceFace } from './PeerAvatars'
import { AgentTime } from './AgentTime'
import { DotMatrix } from './ui/dot-matrix'
import { Pressable } from './ui/pressable'
import { useT } from '../lib/i18n'

/** How long each active agent's line holds before the next one slips in. */
const ROTATE_MS = 4000

/**
 * The live-presence pill at the centre of the canvas bar. The avatar stack
 * is a fixed roster — you first, then everyone else — and never reorders.
 * Agents that are working wear the silver glaze in place; the 3×3 matrix and
 * a status line ("Claude streaming Canvas editor") follow. With two or more
 * active agents only the status line rotates. With nobody working it reads
 * "N online". In a tight bar the faces scroll and the status gives way first.
 */
export function LivePresence({
  me,
  others,
  onRenameSelf,
}: {
  me: { name: string; image?: string; color: string } | null
  others: Presence[]
  onRenameSelf: () => void
}) {
  const t = useT()
  const active = others.filter(isActiveAgent)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (active.length < 2) return
    const timer = window.setInterval(() => setTick((n) => n + 1), ROTATE_MS)
    return () => window.clearInterval(timer)
  }, [active.length])

  const speaking = active.length ? active[tick % active.length] : undefined
  /* Silent guests have no face in the room, even on a browser that
     remembers the last person who signed in. */
  const online = others.length + (me ? 1 : 0)
  if (!online) return null

  return (
    <BarPill
      className="max-w-full gap-0 pr-3 pl-2 @max-[155px]/presence:pr-2"
      title={others.map(peerDisplayName).join(', ') || t('canvas.justYou')}
      aria-live="polite"
    >
      <span className="-mx-1 flex min-w-0 items-center overflow-x-auto p-1 [scrollbar-width:none]">
        {me && (
          <Pressable
            layout="inline"
            focus="none"
            className="relative z-[1] rounded-full transition-transform hover:z-10 hover:-translate-y-px focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-faint"
            title={t('canvas.youAre', { name: me.name })}
            onClick={onRenameSelf}
          >
            <PresenceFace name={me.name} image={me.image} color={me.color} kind="user" />
          </Pressable>
        )}
        {others.length > 0 && (
          <span className="flex shrink-0 items-center not-first:-ml-[7px]">
            <PeerAvatars others={others} />
          </span>
        )}
      </span>
      {speaking ? (
        <>
          <DotMatrix className="ml-3 shrink-0 @max-[155px]/presence:hidden" />
          <span
            key={speaking.clientId + tick}
            className="ml-2 max-w-[340px] min-w-0 animate-[status-in_0.35s_ease] truncate leading-4 @max-[155px]/presence:sr-only motion-reduce:animate-none"
          >
            <b className="font-medium text-ink">{peerDisplayName(speaking)}</b> {speaking.status}
          </span>
          <span className="ml-2 empty:hidden @max-[240px]/presence:hidden">
            <AgentTime agent={speaking} />
          </span>
        </>
      ) : (
        <span className="ml-2.5 truncate leading-4 @max-[155px]/presence:sr-only">
          {t('canvas.online', { online })}
        </span>
      )}
    </BarPill>
  )
}
