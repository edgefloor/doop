import { useEffect, useState } from 'react'
import { agentKeyOf } from '../../shared/agentIdentity'
import type { Presence } from '../../shared/types'
import { activeSince } from '../lib/agentActivity'
import { elapsedTime } from '../lib/agentChat'
import { useStore } from '../lib/store'

export function Elapsed({ start }: { start: number }) {
  const connected = useStore((s) => s.connected)
  return connected ? <Clock key={start} start={start} /> : null
}

function Clock({ start }: { start: number }) {
  const [time, setTime] = useState(() => elapsedTime(start))
  useEffect(() => {
    const timer = window.setInterval(() => setTime(elapsedTime(start)), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return time
}

export function AgentTime({ agent }: { agent: Presence }) {
  const key = agentKeyOf(agent)
  const start = useStore((s) => activeSince(s, key))
  if (!start) return null
  return (
    <span aria-hidden="true" data-agent-time="" className="shrink-0 text-caption text-ink-faint tabular-nums">
      <Elapsed start={start} />
    </span>
  )
}
