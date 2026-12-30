import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { workerConfig } from '../workers/orbit/config.ts'
import { launchArgs, type Sandbox } from '../workers/orbit/container.ts'
import { ExecutionManager, workspaceKey } from '../workers/orbit/manager.ts'
import { workerServer } from '../workers/orbit/http.ts'
import { parseWorkers, workerCall } from '../server/orbit/workers.ts'
import { RemoteWorkspace } from '../server/orbit/remoteWorkspace.ts'
import { hostThread, markInteractive } from '../server/orbit/hostAccess.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'
import { createHash, randomUUID } from 'node:crypto'

const token = 'a'.repeat(48)
const worker = { id: 'default', url: 'http://127.0.0.1:4402', users: ['alice'], token, runtime: 'runsc' as const }
const alice = { user: 'alice', team: 'one', canvas: 'c', thread: 'a' }
const bob = { ...alice, user: 'bob' }
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.useRealTimers()
  unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
function setup(overrides: Partial<Sandbox> = {}) {
  const data = mkdtempSync(join(tmpdir(), 'orbit-worker-'))
  cleanups.push(() => rmSync(data, { recursive: true, force: true }))
  const config = workerConfig({ ORBIT_DATA: data, ORBIT_SLOTS: '2', ORBIT_WORKER_TOKEN: token })
  const start = vi.fn(async () => {})
  const destroy = vi.fn(async () => {})
  const manager = new ExecutionManager(config, () => ({
    start,
    destroy,
    save: async (archive) => {
      writeFileSync(archive, 'abc')
      return { bytes: 3, files: ['demo.txt'], digest: createHash('sha256').update('abc').digest('hex') }
    },
    execute: async () => ({ pending: false, value: true }),
    ...overrides,
  }))
  cleanups.push(() => manager.shutdown())
  return { config, manager, start, destroy }
}

it('fails closed on unsafe assignments and never silently falls back to the host', () => {
  expect(parseWorkers(JSON.stringify([worker]))).toEqual([worker])
  for (const entry of [
    { ...worker, users: ['*'] },
    { ...worker, url: 'http://remote.test' },
    { ...worker, token: 'short' },
  ])
    expect(() => parseWorkers(JSON.stringify([entry]))).toThrow('Invalid Orbit')
  expect(() => parseWorkers(JSON.stringify([worker, worker]))).toThrow()
  stubEnv('TONDO_ORBIT_WORKERS', JSON.stringify([worker]))
  const card = { id: 'a', queuedByUserId: 'alice', agentName: 'Orbit', status: 'test', color: '#123', startedAt: 1 }
  const thread = {
    canvasId: 'c',
    requesterId: 'alice',
    agent: 'Orbit',
    provider: 'test',
    commentCount: 0,
    cards: [card],
    claimed: [],
    tasks: [card],
  }
  expect(hostThread(thread)).toBeUndefined()
  markInteractive(card, 'bob')
  expect(hostThread(thread)).toBeUndefined()
  markInteractive(card, 'alice')
  expect(hostThread(thread)).toBe('a')
  expect(hostThread({ ...thread, commentCount: 1 })).toBeUndefined()
  stubEnv('TONDO_ORBIT_WORKERS', undefined)
  stubEnv('TONDO_ORBIT_HOST_USER_ID', 'alice')
  expect(hostThread(thread)).toBeUndefined()
  expect(() => stubEnv('TONDO_ORBIT_WORKERS', JSON.stringify([worker]))).toThrow('either')
})

it('launches fixed non-root offline sandboxes with bounded resources, no application mount or credentials', () => {
  const { config } = setup()
  const args = launchArgs(config, 'orbit-test')
  expect(args).toEqual(
    expect.arrayContaining([
      '--runtime',
      'runsc',
      '--read-only',
      '--network=none',
      '--user=1000:1000',
      '--cap-drop=ALL',
      '--memory=2048m',
      '--pids-limit=256',
      '--cpus=1',
    ]),
  )
  expect(args.join(' ')).not.toMatch(/--volume|--mount|--privileged|--env|docker\.sock/)
  expect(args.join(' ')).not.toContain(token)
  expect(
    new Set(
      [alice, bob, { ...alice, team: 'two' }, { ...alice, canvas: 'other' }, { ...alice, thread: 'b' }].map(
        workspaceKey,
      ),
    ).size,
  ).toBe(5)
})

it('isolates owners, schedules past a saturated user and holds capacity until destruction', async () => {
  const { manager, destroy } = setup()
  const a = manager.open(alice, false)
  expect(() => manager.open(alice, false)).toThrow('leased')
  const b = manager.open({ ...alice, thread: 'second' }, false)
  const c = manager.open(bob, false)
  await Promise.resolve()
  expect(manager.renew(a.id, a.token)).toBe('running')
  expect(manager.renew(b.id, b.token)).toBe('queued')
  expect(manager.renew(c.id, c.token)).toBe('running')
  expect(() => manager.renew(c.id, a.token)).toThrow()
  expect(manager.status('bob').environments.map((e) => e.id)).toEqual([c.id])
  await expect(manager.manage(a.id, 'bob', 'stop')).rejects.toThrow()
  await expect(manager.manage(a.id, 'alice', 'block')).rejects.toThrow()
  await manager.close(a.id, a.token)
  expect(destroy).toHaveBeenCalledOnce()
  expect(manager.renew(b.id, b.token)).toBe('running')
  await manager.manage('alice', undefined, 'block')
  expect(() => manager.open(alice, false)).toThrow('disabled')
  await manager.manage('alice', undefined, 'allow')
  expect(manager.exists(alice)).toBe(true)
  expect(() => manager.download(a.id, 'bob')).toThrow()
  await manager.manage(a.id, 'alice', 'delete')
  expect(() => manager.open(alice, true)).toThrow()
})

it('revokes abandoned leases and purges inactive workspaces', async () => {
  vi.useFakeTimers()
  const { manager } = setup()
  const lease = manager.open(alice, false)
  await Promise.resolve()
  vi.advanceTimersByTime(61000)
  manager.sweep()
  await manager.manage(lease.id, 'alice', 'stop')
  expect(() => manager.renew(lease.id, lease.token)).toThrow()
  vi.advanceTimersByTime(31 * 86400000)
  manager.expire()
  expect(manager.status().environments).toHaveLength(0)
})

it('uses the real worker transport, rejects wrong credentials/runtime and resumes private files', async () => {
  const { config, manager, start } = setup({
    execute: async (op) =>
      op.op === 'read' && op.path === 'missing'
        ? { pending: false, error: 'File unavailable' }
        : {
            pending: op.op === 'exec' && op.command === 'pending',
            value:
              op.op === 'exec'
                ? {
                    id: randomUUID(),
                    running: false,
                    exitCode: 0,
                    signal: null,
                    output: op.command,
                    logTruncated: false,
                  }
                : Buffer.from('ok').toString('base64'),
          },
  })
  const server = workerServer(config, manager).listen(0, '127.0.0.1')
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  const w = { ...worker, url: 'http://127.0.0.1:' + (typeof address === 'object' && address?.port) }
  await expect(workerCall({ ...w, token: 'invalid' }, 'open', { scope: alice })).rejects.toThrow()
  await expect(workerCall({ ...w, runtime: 'runc' }, 'open', { scope: alice })).rejects.toThrow('mismatch')
  const controller = new AbortController()
  const open = () =>
    new RemoteWorkspace(
      w,
      alice,
      controller,
      async () => {},
      () => {},
    )
  const first = open()
  await first.enter(controller.signal)
  expect((await first.exec('test', 10, false, controller.signal)).output).toBe('test')
  await expect(first.read('missing', 10)).rejects.toThrow('File unavailable')
  expect((await first.read('note', 10)).toString()).toBe('ok')
  await expect(first.read('note', 1)).rejects.toThrow('Invalid workspace file')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await first.exec('pending', 10, false, controller.signal)
  await first.checkpoint()
  vi.advanceTimersByTime(6 * 60000)
  expect(manager.exists(alice)).toBe(false)
  expect((await first.read('note', 10)).toString()).toBe('ok')
  expect(start).toHaveBeenCalledOnce()
  await first.checkpoint()
  vi.advanceTimersByTime(4 * 60000)
  await first.checkpoint()
  vi.advanceTimersByTime(60000)
  vi.useRealTimers()
  // Resume immediately, even while the old container is being removed.
  expect((await first.read('note', 10)).toString()).toBe('ok')
  expect(start).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenLastCalledWith(true)
  expect(controller.signal.aborted).toBe(false)
  await first.close()
  const next = open()
  expect(await next.exists()).toBe(true)
  await next.enter(controller.signal)
  expect(start).toHaveBeenLastCalledWith(true)
  await next.close()
  expect(manager.status('alice').environments[0]).toMatchObject({ state: 'suspended', runs: 3, files: ['demo.txt'] })
})

it('keeps revocations independent of stored files and private to administrators', async () => {
  const { manager } = setup()
  const a = manager.open(alice, false)
  await manager.manage('alice', undefined, 'block')
  await manager.manage(a.id, undefined, 'delete')
  expect(manager.status().blockedUsers).toEqual(['alice'])
  expect(manager.status('bob').blockedUsers).toEqual([])
  await expect(manager.manage('alice', 'bob', 'allow')).rejects.toThrow()
  expect(() => manager.open(alice, false)).toThrow('disabled')
  await manager.manage('alice', undefined, 'allow')
  expect(manager.open(alice, false)).toBeDefined()
})

it('bounds queues and retains the previous checkpoint on abort', async () => {
  const { manager, config } = setup()
  config.perUserWorkspaces = 1
  config.maxWorkspaces = 2
  const a = manager.open(alice, false)
  expect(() => manager.open({ ...alice, thread: 'b' }, false)).toThrow('limit')
  manager.open(bob, false)
  expect(() => manager.open({ ...bob, user: 'c' }, false)).toThrow('limit')
  await Promise.resolve()
  await manager.close(a.id, a.token, true)
  expect(manager.exists(alice)).toBe(false)
  expect(manager.status('alice').environments[0]?.lastEvent).toBe('aborted')
})

it('allows every waiting owner a turn even behind a busy owner with a long queue', async () => {
  const { manager, config } = setup()
  config.slots = 1
  const first = manager.open(alice, false)
  const queued = [alice, alice, alice, bob, bob, { ...alice, user: 'third' }].map((s, i) =>
    manager.open({ ...s, thread: String(i) }, false),
  )
  await manager.close(first.id, first.token)
  for (const index of [0, 3, 5, 1, 4, 2]) {
    const l = queued[index]!
    expect(manager.renew(l.id, l.token)).toBe('running')
    await manager.close(l.id, l.token)
  }
})

it('rejects a missing checkpoint even on an ordinary follow-up and discards interrupted copies at boot', async () => {
  const { config, manager } = setup()
  const a = manager.open(alice, false)
  await Promise.resolve()
  await manager.close(a.id, a.token)
  const file = manager.download(a.id, alice.user)
  rmSync(file)
  writeFileSync(file + '.partial', 'unfinished')
  expect(() => manager.open(alice, false)).toThrow('Saved workspace unavailable')
  manager.open(bob, false)
  await manager.manage('bob', undefined, 'block')
  await manager.shutdown()
  cleanups.pop()
  const restarted = new ExecutionManager(config)
  cleanups.push(() => restarted.shutdown())
  expect(() => rmSync(file + '.partial')).toThrow()
  expect(() => restarted.open(bob, false)).toThrow('disabled')
  expect(restarted.exists(alice)).toBe(false)
})

it('applies account limits to queued runs and retains settings and audit history after deletion and restart', async () => {
  const { manager, config } = setup()
  const a = manager.open(alice, false)
  const b = manager.open({ ...alice, thread: 'b' }, false)
  expect(b.state).toBe('queued')
  expect(() => manager.setQuota('alice', { concurrency: 3, workspaces: 2 }, 'operator')).toThrow('limits')
  expect(() => manager.setQuota('alice', { concurrency: 1, workspaces: 0 }, 'operator')).toThrow('limits')
  manager.setQuota('alice', { concurrency: 2, workspaces: 2 }, 'operator')
  await Promise.resolve()
  expect(manager.renew(b.id, b.token)).toBe('running')
  expect(() => manager.open({ ...alice, thread: 'c' }, false)).toThrow('limit')
  expect(manager.status('bob').perUser).toBe(1)
  expect(manager.status('bob').history).toHaveLength(0)
  expect(manager.status('alice').capacity).toBeUndefined()
  expect(manager.status().capacity?.freeDisk).toBeGreaterThan(0)
  manager.setQuota('alice', { concurrency: 1, workspaces: 1 }, 'operator')
  expect(manager.renew(a.id, a.token)).toBe('running')
  await manager.manage(a.id, undefined, 'stop', 'operator')
  await manager.manage(a.id, undefined, 'delete', 'operator')
  expect(manager.status('alice').history.every((e) => e.actor === null)).toBe(true)
  await manager.shutdown()
  cleanups.pop()
  const next = new ExecutionManager(config)
  cleanups.push(() => next.shutdown())
  expect(next.status().quotas).toEqual([{ user: 'alice', concurrency: 1, workspaces: 1 }])
  expect(next.status().history).toContainEqual(
    expect.objectContaining({ actor: 'operator', environment: a.id, action: 'delete' }),
  )
  expect(next.status('alice').perUserWorkspaces).toBe(1)
  next.setQuota('alice', null, 'operator')
  expect(next.status('alice').perUserWorkspaces).toBe(config.perUserWorkspaces)
  expect(next.status().quotas).toEqual([])
})

it('preserves the committed archive through a failed write and restores verified offline copies', async () => {
  const { copyStore } = await import('../workers/orbit/snapshot.ts')
  const { readFileSync, existsSync } = await import('node:fs')
  let fail = false
  const { manager, config } = setup({
    save: async (path) => {
      if (fail) {
        writeFileSync(path, 'partial')
        throw new Error('ENOSPC')
      }
      writeFileSync(path, 'good')
      return { digest: createHash('sha256').update('good').digest('hex'), bytes: 4, files: ['original'] }
    },
  })
  const lease = manager.open(alice, false)
  await Promise.resolve()
  await manager.call(lease.id, lease.token, { op: 'save' })
  const saved = manager.download(lease.id, alice.user)
  await manager.call(lease.id, lease.token, { op: 'write', path: 'x', data: 'eA==' })
  fail = true
  await expect(manager.call(lease.id, lease.token, { op: 'save' })).rejects.toThrow('ENOSPC')
  await manager.manage(lease.id, 'alice', 'stop')
  expect(readFileSync(manager.download(lease.id, alice.user), 'utf8')).toBe('good')
  await manager.manage('bob', undefined, 'block')
  await manager.shutdown()
  cleanups.pop()
  const restored = join(config.data, 'restored')
  expect(await copyStore(config.data, restored)).toBe(1)
  await expect(copyStore(config.data, restored)).rejects.toThrow()
  const next = new ExecutionManager({ ...config, data: restored })
  cleanups.push(() => next.shutdown())
  expect(next.exists(alice)).toBe(true)
  expect(() => next.open(bob, false)).toThrow('disabled')
  expect(readFileSync(next.download(lease.id, alice.user), 'utf8')).toBe('good')
  writeFileSync(saved, 'evil')
  const damaged = join(config.data, 'damaged')
  await expect(copyStore(config.data, damaged)).rejects.toThrow('checksum')
  expect(existsSync(damaged)).toBe(false)
})

it('recovers the committed pointer when SQLite rejects a completed archive', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { readFileSync, readdirSync } = await import('node:fs')
  let data = 'first'
  const { manager, config } = setup({
    save: async (path) => {
      writeFileSync(path, data)
      return { digest: createHash('sha256').update(data).digest('hex'), bytes: data.length, files: [data] }
    },
  })
  const lease = manager.open(alice, false)
  await Promise.resolve()
  await manager.call(lease.id, lease.token, { op: 'save' })
  const db = new DatabaseSync(join(config.data, 'environments.sqlite'))
  db.exec("CREATE TRIGGER failSave BEFORE UPDATE OF digest ON environments BEGIN SELECT RAISE(FAIL, 'disk error'); END")
  db.close()
  data = 'second'
  await manager.call(lease.id, lease.token, { op: 'write', path: 'x', data: 'eA==' })
  await expect(manager.call(lease.id, lease.token, { op: 'save' })).rejects.toThrow('disk error')
  await manager.shutdown()
  cleanups.pop()
  const next = new ExecutionManager(config)
  cleanups.push(() => next.shutdown())
  expect(readFileSync(next.download(lease.id, alice.user), 'utf8')).toBe('first')
  expect(next.status('alice').environments[0]?.files).toEqual(['first'])
  expect(readdirSync(config.data).filter((name) => name.endsWith('.tar'))).toHaveLength(1)
})

it('marks a lost controller as a recoverable workspace interruption instead of user cancellation', async () => {
  const { WorkspaceLost } = await import('../server/orbit/recovery.ts')
  const { config, manager } = setup()
  const server = workerServer(config, manager).listen(0, '127.0.0.1')
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  const controller = new AbortController()
  const remote = new RemoteWorkspace(
    { ...worker, url: 'http://127.0.0.1:' + (typeof address === 'object' && address?.port) },
    alice,
    controller,
    async () => {},
    () => {},
  )
  try {
    await remote.enter(controller.signal)
    await manager.manage(workspaceKey(alice), 'alice', 'stop')
    await expect(remote.read('note', 10)).rejects.toThrow('lease ended')
    expect(controller.signal.reason).toBeInstanceOf(WorkspaceLost)
  } finally {
    await remote.close()
  }
})

it('drains current and queued leases while rejecting new work and preserving workspace identity', async () => {
  const { manager } = setup()
  const scope = { ...alice, attempt: randomUUID() }
  expect(workspaceKey(scope)).toBe(workspaceKey(alice))
  const a = manager.open(scope, false)
  const b = manager.open({ ...alice, thread: 'two' }, false)
  expect(b.state).toBe('queued')
  manager.drain(true, 'admin')
  expect(manager.status().draining).toBe(true)
  expect(() => manager.open(bob, false)).toThrow('draining')
  await Promise.resolve()
  await manager.close(a.id, a.token)
  expect(manager.renew(b.id, b.token)).toBe('running')
  await manager.close(b.id, b.token)
  expect(manager.exists(alice)).toBe(true)
  manager.drain(false, 'admin')
  expect(manager.open(alice, true)).toBeDefined()
})
