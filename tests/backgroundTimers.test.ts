import { expect, it, vi } from 'vitest'

it('starts idle stream checks and local agent expiry only once and only when asked', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const actions = await import('../server/actions.ts')
    const { localAgentRuns, startLocalAgentExpiry } = await import('../server/localAgentRuns.ts')
    const settle = vi.fn()
    actions.settleIdleStreamsWith(settle)
    const expire = vi.spyOn(localAgentRuns, 'expire').mockResolvedValue(undefined)

    vi.advanceTimersByTime(5_000)
    expect(settle).not.toHaveBeenCalled()
    expect(expire).not.toHaveBeenCalled()

    for (let i = 0; i < 2; i++) {
      actions.startIdleStreamChecks()
      startLocalAgentExpiry()
    }
    vi.advanceTimersByTime(1000)
    expect(settle).toHaveBeenCalledTimes(1)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5_000 - 1000)
    expect(expire).toHaveBeenCalledTimes(1)
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
