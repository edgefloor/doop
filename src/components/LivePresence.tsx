import { peerDisplayName, agentDisplayName } from '../lib/roleDisplayName'
import { useEffect, useState } from 'react'
import type { Presence } from '../../shared/types'
import { BarPill } from './TopBar'
import { useAgentProgress, WorkMark } from './AgentProgress'
import { PeerAvatars, PresenceFace } from './PeerAvatars'
import { AgentTime } from './AgentTime'
import { Pressable } from './ui/pressable'
import { useT } from '../lib/i18n'

/** How long each active agent's line holds before the next one slips in. */
const ROTATE_MS = 4000

// Keep the room roster independent of the work queue. A queued task
// may have no presence yet and must never increase the online count.
export function LivePresence({
  showWork,
  me,
  others,
  onRenameSelf,
}: {
  showWork: boolean
  me: { name: string; image?: string; color: string } | null
  others: Presence[]
  onRenameSelf: () => void
}) {
  const t = useT()
  const { compact } = useAgentProgress()
  const active = showWork ? compact.filter((w) => w.presence?.kind !== 'user') : []
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (active.length < 2) return
    const timer = window.setInterval(() => setTick((n) => n + 1), ROTATE_MS)
    return () => window.clearInterval(timer)
  }, [active.length])

  const speaking = active.length ? active[tick % active.length] : undefined
  const mark = speaking && <WorkMark work={speaking} />
  /* Silent guests have no face in the room, even on a browser that
     remembers the last person who signed in. */
  const online = others.length + (me ? 1 : 0)
  if (!online && !speaking) return null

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
            <PeerAvatars others={others} speaker={speaking?.presence} mark={mark} />
          </span>
        )}
      </span>
      {speaking ? (
        <>
          {!speaking.presence && <span className="ml-2 flex shrink-0 @max-[155px]/presence:hidden">{mark}</span>}
          <span
            data-compact-activity={speaking.key}
            key={speaking.key + tick}
            className="ml-2 max-w-[340px] min-w-0 animate-[status-in_0.35s_ease] truncate leading-4 @max-[155px]/presence:sr-only motion-reduce:animate-none"
          >
            {speaking.name && <b className="font-medium text-ink">{agentDisplayName(speaking.name)}</b>}{' '}
            {speaking.status}
          </span>
          <span className="ml-2 empty:hidden @max-[240px]/presence:hidden">
            {speaking.presence && <AgentTime agent={speaking.presence} />}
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
