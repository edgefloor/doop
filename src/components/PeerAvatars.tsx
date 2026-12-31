import { peerDisplayName } from '../lib/roleDisplayName'
import type { CSSProperties, ReactNode } from 'react'
import type { Presence } from '../../shared/types'
import { isActiveAgent } from '../lib/agentActivity'
import { useStore } from '../lib/store'
import { Avatar } from './ui/avatar'
import { Pressable } from './ui/pressable'
import { cn } from '@/lib/utils'
import { useT, type Translate } from '../lib/i18n'

/** One face in the presence stack — the shared Avatar, under the name the
 *  canvas chrome has always called it. */
export function PresenceFace(props: {
  children?: ReactNode
  name: string
  image?: string
  color: string
  kind: Presence['kind']
  brand?: Presence['brand']
  glaze?: boolean
  glazeDelay?: number
  size?: number
  className?: string
  style?: CSSProperties
}) {
  return <Avatar {...props} />
}

/** The other people and agents on the canvas, as faces in the presence
 *  stack. Every face is a toggle: click to follow, click again to let go. A
 *  person is followed by their camera; an agent to the frame it works on, and
 *  on through its idle spells (FollowFrame keeps it named while it is out of
 *  the stack). The stack is a fixed roster — working agents glaze in place. */
export function PeerAvatars({ others, speaker, mark }: { others: Presence[]; speaker?: Presence; mark?: ReactNode }) {
  /* the second, third… active agent offsets its sweep so they alternate */
  const glazeOrder = new Map(others.filter(isActiveAgent).map((p, index) => [p.clientId, index]))
  return (
    <>
      {others.map((p) => (
        <FollowAvatar
          key={p.clientId}
          presence={p}
          mark={speaker?.clientId === p.clientId ? mark : undefined}
          glazeDelay={((glazeOrder.get(p.clientId) ?? 0) % 2) * 1.3}
        />
      ))}
    </>
  )
}

/* Every face sits on a fixed stacking level (later faces overlap earlier
   ones, working agents above the rest). The hover lift is a transform, and a
   transform makes its own stacking layer: without the fixed level the face
   would drop behind its neighbours while the lift animates in or out. The
   hovered or focused face is raised above them all. */
const stacked = 'relative z-[1] -ml-[7px] rounded-full first:ml-0'
const clickable =
  'transition-transform hover:z-10 hover:-translate-y-px focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-faint'

function presenceLabel(p: Presence, t: Translate) {
  const agent = p.owner ? t('canvas.agentOf', { owner: p.owner }) : t('canvas.agent')
  return `${peerDisplayName(p)}${p.kind === 'agent' ? ` (${agent})` : ''}${p.status ? ` — ${p.status}` : ''}`
}

function FollowAvatar({ presence: p, glazeDelay, mark }: { presence: Presence; glazeDelay: number; mark?: ReactNode }) {
  const t = useT()
  const followed = useStore((s) => s.following === p.clientId)
  const setFollowing = useStore((s) => s.setFollowing)
  const active = isActiveAgent(p)
  const title = followed
    ? t('canvas.stopFollowing', { name: peerDisplayName(p) })
    : p.kind === 'agent'
      ? t('canvas.followAgent', { label: presenceLabel(p, t) })
      : t('canvas.followAround', { name: peerDisplayName(p) })
  return (
    <Pressable
      layout="inline"
      focus="none"
      /* lifted so the next avatar in the stack does not paint over the halo */
      className={cn(stacked, clickable, 'relative', active && 'z-[2]', followed && 'z-10')}
      aria-pressed={followed}
      title={title}
      onClick={() => setFollowing(followed ? null : p.clientId)}
    >
      <PresenceFace
        name={peerDisplayName(p)}
        image={p.image}
        color={p.color}
        kind={p.kind}
        brand={p.brand}
        glaze={active && !mark}
        glazeDelay={glazeDelay}
        /* a halo in their color marks who we are following */
        style={followed ? { boxShadow: `0 0 0 2px var(--surface), 0 0 0 3.5px ${p.color}` } : undefined}
      >
        {mark}
      </PresenceFace>
    </Pressable>
  )
}
