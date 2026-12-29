import { expect, it } from 'vitest'
import { agentActivity } from '../src/lib/agentActivity'
import type { AgentTask } from '../shared/types'

const status: AgentTask = {
  id: 'status',
  agentName: 'Claude',
  agentKey: 'one',
  color: '#000',
  status: 'Working',
  startedAt: 1,
}
const prompt = { ...status, id: 'prompt', queuedBy: 'Ada' }

it('counts one agent per identity across prompts and announcements', () => {
  const other = { ...prompt, id: 'other', agentKey: 'two' }
  const tasks = [
    other,
    { ...prompt, id: 'old', failedAt: 2 },
    status,
    prompt,
    { ...prompt, id: 'earlier' },
    { ...prompt, agentName: '', agentKey: 'three' },
  ]
  const activity = agentActivity({ tasks })
  expect(activity).toMatchObject({ agentCount: 2, hasChat: true, working: [status], finished: [], recentCount: 1 })
  expect(activity.activeCards.get('one')).toBe(prompt)
  expect(activity.activeCards.get('two')).toBe(other)
  expect(agentActivity({ tasks })).toBe(activity)
  expect(agentActivity({ tasks: [status] })).toMatchObject({ agentCount: 1, hasChat: false })
})

it('separates waiting and failed repo jobs from chat without counting an unclaimed job as an agent', () => {
  const waiting: AgentTask = { ...prompt, id: 'job', kind: 'sketch', agentName: '' }
  const failed = { ...waiting, id: 'failed', failedAt: 2 }
  const tasks = [waiting, failed, { ...prompt, endedAt: 3 }]
  const activity = agentActivity({ tasks })
  expect(activity).toMatchObject({ agentCount: 0, working: [waiting], finished: [failed], recentCount: 2 })
  expect(activity.activeCards.size).toBe(0)
})
