import { describe, expect, it, vi } from 'vitest'
import { executeGuardedBatch } from '../packages/orbit/src/batch.ts'

describe('guarded tool batches', () => {
  it('runs website imports first and skips a speculative mutation after access is blocked', async () => {
    const calls = [{ name: 'create_frame' }, { name: 'import_webpage' }]
    const executed: string[] = []
    let blocked: string | undefined
    const execute = vi.fn(async (call: (typeof calls)[number]) => {
      executed.push(call.name)
      if (call.name === 'import_webpage') blocked = 'website blocked'
      return `${call.name}:executed`
    })

    const results = await executeGuardedBatch(calls, {
      priority: (call) => (call.name === 'import_webpage' ? 1 : 0),
      blocked: () => blocked,
      execute,
      skipped: (call, reason) => `${call.name}:skipped:${reason}`,
    })

    expect(executed).toEqual(['import_webpage'])
    expect(results).toEqual(['create_frame:skipped:website blocked', 'import_webpage:executed'])
  })

  it('can enforce a turn boundary after a successful website import', async () => {
    const calls = [{ name: 'create_frame' }, { name: 'import_webpage' }]
    const execute = vi.fn(async (call: (typeof calls)[number]) => `${call.name}:executed`)

    const results = await executeGuardedBatch(calls, {
      priority: (call) => (call.name === 'import_webpage' ? 1 : 0),
      blocked: (call) => (call.name === 'import_webpage' ? undefined : 'inspect the imported source first'),
      execute,
      skipped: (call, reason) => `${call.name}:skipped:${reason}`,
    })

    expect(execute).toHaveBeenCalledTimes(1)
    expect(results).toEqual(['create_frame:skipped:inspect the imported source first', 'import_webpage:executed'])
  })
})

it('overlaps only adjacent permitted reads, bounding concurrency and preserving barriers and result order', async () => {
  let active = 0,
    peak = 0
  const sequence: string[] = []
  const calls = ['a', 'b', 'c', 'd', 'write', 'e']
  const result = await executeGuardedBatch(calls, {
    parallelRead: (id) => id !== 'write',
    blocked: () => undefined,
    skipped: () => 'skipped',
    execute: async (id) => {
      if (id === 'write') expect(active).toBe(0)
      peak = Math.max(peak, ++active)
      sequence.push('start ' + id)
      await Promise.resolve()
      sequence.push('finish ' + id)
      active--
      return id
    },
  })
  expect(peak).toBe(3)
  expect(sequence.indexOf('start e')).toBeGreaterThan(sequence.indexOf('finish write'))
  expect(result).toEqual(calls)
})

it('drains reads after an error and never starts the following write', async () => {
  const log: string[] = []
  await expect(
    executeGuardedBatch(['fail', 'read', 'write'], {
      parallelRead: (id) => id !== 'write',
      blocked: () => undefined,
      skipped: () => 0,
      execute: async (id) => {
        if (id === 'fail') throw new Error('test failure')
        await new Promise((resolve) => setImmediate(resolve))
        return log.push(id)
      },
    }),
  ).rejects.toThrow('test failure')
  expect(log).toEqual(['read'])
})
