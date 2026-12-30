import { expect, it, vi } from 'vitest'
import type { Actor, AgentTask } from '../shared/types.ts'
import { recordStatus, trackActivity } from '../server/orbit/activity.ts'

it('coalesces public updates by message, isolates simultaneous runs and ignores interrupted or closed streams', ({
  onTestFinished,
}) => {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const actor: Actor = { name: 'Orbit', kind: 'agent', color: 'blue' }
  const work: AgentTask = { id: 'a', agentName: actor.name, startedAt: 1, status: 'Check', color: actor.color }
  const publish = vi.fn()
  const activity = trackActivity(actor, work, publish)
  const generation = new AbortController()
  const stream = activity.turn(generation.signal)
  recordStatus({ ...actor }, 'Other canvas')
  recordStatus(actor, 'Reading')
  stream('m', 'Checking')
  stream('m', 'Checking fit')
  generation.abort()
  stream('m', 'Discard this')
  expect(work.orbitActivity).toEqual([
    { seq: 1, kind: 'status', text: 'Reading' },
    { seq: 2, kind: 'commentary', text: 'Checking fit' },
  ])
  vi.advanceTimersByTime(200)
  expect(publish).toHaveBeenCalledTimes(1)
  activity.archive()
  const next = activity.turn(new AbortController().signal)
  next('m', 'Checking fit')
  expect(work.orbitActivity?.[1]?.previous).toBe(true)
  expect(work.orbitActivity?.at(-1)).toEqual({ seq: 3, kind: 'commentary', text: 'Checking fit' })
  activity.close()
  next('m', 'Late')
  recordStatus(actor, 'Closed')
  vi.runAllTimers()
  expect(publish).toHaveBeenCalledTimes(1)
  expect(work.orbitActivity?.at(-1)?.text).toBe('Checking fit')
})

it('bounds reconnect snapshots while retaining sequence numbers across attempts', () => {
  const actor: Actor = { name: 'Orbit', kind: 'agent', color: 'blue' }
  const work: AgentTask = { id: 'a', agentName: actor.name, startedAt: 1, status: 'Check', color: actor.color }
  const first = trackActivity(actor, work, vi.fn())
  for (let n = 0; n < 40; n++) recordStatus(actor, String(n))
  first.close()
  expect(work.orbitActivity).toHaveLength(20)
  expect(work.orbitActivity?.[0]?.seq).toBe(21)
  const second = trackActivity(actor, work, vi.fn())
  const stream = second.turn(new AbortController().signal)
  stream('0', 'x'.repeat(1599) + '🟢')
  expect(work.orbitActivity?.at(-1)?.text.endsWith('\uFFFD')).toBe(true)
  for (let n = 0; n < 5; n++) stream(String(n), String(n).repeat(3000))
  second.close()
  expect(work.orbitActivity?.map((e) => [e.seq, e.text.length])).toEqual([
    [43, 1600],
    [44, 1600],
    [45, 1600],
  ])
})

it('keeps distinct frame targets for consecutive steps with the same title', () => {
  const actor: Actor = { name: 'Orbit', kind: 'agent', color: 'blue' }
  const work: AgentTask = { id: 'a', agentName: actor.name, startedAt: 1, status: 'Check', color: actor.color }
  const activity = trackActivity(actor, work, () => {})
  recordStatus(actor, 'Checking “Card”…', 'first')
  recordStatus(actor, 'Checking “Card”…', 'second')
  recordStatus(actor, 'Checking “Card”…', 'second')
  recordStatus(actor, 'Building a new frame…')
  expect(work.orbitActivity?.map((e) => e.frameId)).toEqual(['first', 'second', undefined])
  activity.close()
})
