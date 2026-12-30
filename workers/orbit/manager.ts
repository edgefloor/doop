import { Archives } from './archives.ts'
import { WorkerUsage } from './usage.ts'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import type {
  Environment,
  ExecutionScope,
  UserQuota,
  WorkerStatus,
  WorkspaceOperation,
} from '../../shared/orbitExecution.ts'
import type { WorkerConfig } from './config.ts'
import { DockerSandbox, type Sandbox } from './container.ts'

type Lease = {
  attempt?: string
  id: string
  user: string
  token: string
  created: number
  until: number
  started: number | null
  state: Exclude<Environment['state'], 'suspended'>
  box?: Sandbox
  busy?: Promise<unknown>
  stopping?: Promise<void>
  dirty: boolean
}

export function workspaceKey(scope: ExecutionScope) {
  return createHash('sha256')
    .update(JSON.stringify([scope.user, scope.team, scope.canvas, scope.thread]))
    .digest('hex')
}

export class Denied extends Error {}

// Single writer per worker. Tondo owns the durable card queue and recovery.
// A lease is deliberately ephemeral: boot never replays a shell command.
export class ExecutionManager {
  private archives: Archives
  private config: WorkerConfig
  private db: DatabaseSync
  private usage: WorkerUsage
  private leases = new Map<string, Lease>()
  private waiting = new Set<string>()
  private create: (file: string) => Sandbox
  private closing = false
  private draining = false

  constructor(c: WorkerConfig, create = (file: string): Sandbox => new DockerSandbox(c, file)) {
    this.config = c
    this.create = create
    mkdirSync(c.data, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(c.data, 'environments.sqlite'))
    this.db.exec(`CREATE TABLE IF NOT EXISTS environments (
      id TEXT PRIMARY KEY, user TEXT NOT NULL, canvas TEXT NOT NULL, team TEXT NOT NULL, thread TEXT NOT NULL,
      bytes INTEGER DEFAULT 0, updated INTEGER NOT NULL, runs INTEGER DEFAULT 0, runtimeMs INTEGER DEFAULT 0,
      lastEvent TEXT DEFAULT 'created', files TEXT DEFAULT '[]');
      CREATE TABLE IF NOT EXISTS blocked (user TEXT PRIMARY KEY);
      `)
    this.usage = new WorkerUsage(this.db, c)
    for (const { id, user } of this.db
      .prepare(
        "UPDATE environments SET lastEvent='interrupted' WHERE lastEvent IN ('queued','starting','running') RETURNING id,user",
      )
      .all())
      this.usage.record(String(user), String(id), 'interrupted')
    this.archives = new Archives(this.db, c.data)
    this.expire()
  }

  private blocked(user: string) {
    return !!this.db.prepare('SELECT 1 FROM blocked WHERE user=?').get(user)
  }
  private row(id: string, user?: string) {
    const row = this.db.prepare('SELECT * FROM environments WHERE id=?').get(id)
    if (!row || (user !== undefined && row.user !== user)) throw new Denied('Workspace unavailable')
    return row
  }
  private event(id: string, name: string) {
    this.db.prepare('UPDATE environments SET lastEvent=?, updated=? WHERE id=?').run(name, Date.now(), id)
  }
  private validArchive(id: string, bytes: number) {
    const file = lstatSync(this.archives.path(id), { throwIfNoEntry: false })
    return !!file?.isFile() && file.size === bytes && bytes <= this.config.storageMB * 1024 * 1024
  }
  exists(scope: ExecutionScope) {
    const id = workspaceKey(scope)
    const row = this.db.prepare('SELECT bytes FROM environments WHERE id=? AND user=?').get(id, scope.user)
    return !!row?.bytes && this.validArchive(id, Number(row.bytes))
  }
  drain(enabled: boolean, actor: string) {
    if (!actor || typeof enabled !== 'boolean') throw new Denied('Invalid drain request')
    if (enabled === this.draining) return
    this.usage.record(actor, null, enabled ? 'drain' : 'resume', actor)
    this.draining = enabled
  }
  open(scope: ExecutionScope, requireExisting: boolean) {
    if (this.draining) throw new Denied('Workspace worker is draining for maintenance')
    const { user, canvas, team, thread } = scope
    const id = workspaceKey(scope)
    const c = this.config
    if (this.closing || this.blocked(user)) throw new Denied('Execution disabled')
    if (this.leases.has(id)) throw new Denied('Workspace already leased')
    const prior = this.db.prepare('SELECT bytes FROM environments WHERE id=?').get(id)
    if ((requireExisting || prior?.bytes) && !this.exists(scope)) throw new Denied('Saved workspace unavailable')
    if (!prior) {
      const counts = this.db
        .prepare('SELECT count(*) AS total, count(*) FILTER(WHERE user=?) AS personal FROM environments')
        .get(user)!
      if (Number(counts.total) >= c.maxWorkspaces || Number(counts.personal) >= this.usage.limits(user).workspaces)
        throw new Denied('Workspace limit reached. Delete an unused environment.')
      this.db
        .prepare('INSERT INTO environments(id,user,canvas,team,thread,updated) VALUES(?,?,?,?,?,?)')
        .run(id, user, canvas, team, thread, Date.now())
    }
    const l: Lease = {
      attempt: scope.attempt,
      id,
      user,
      created: Date.now(),
      until: Date.now() + 60000,
      started: null,
      token: randomUUID(),
      state: 'queued',
      dirty: false,
    }
    this.leases.set(id, l)
    this.waiting.add(user)
    this.usage.record(user, id, 'queued', undefined, undefined, l.attempt)
    this.event(id, 'queued')
    this.schedule()
    return { id, token: l.token, state: l.state }
  }
  private schedule() {
    if (this.closing) return
    const c = this.config
    const active = [...this.leases.values()].filter((l) => l.state !== 'queued')
    const counts = new Map<string, number>()
    for (const l of active) counts.set(l.user, (counts.get(l.user) ?? 0) + 1)
    for (let slot = active.length; slot < c.slots; slot++) {
      // FIFO within each user, round-robin across eligible users.
      const user = [...this.waiting].find((u) => (counts.get(u) ?? 0) < this.usage.limits(u).concurrency)
      if (!user) return
      const waiting = [...this.leases.values()].filter(
        (l) => l.state === 'queued' && l.user === user && !this.expired(l),
      )
      this.waiting.delete(user)
      if (waiting.length > 1) this.waiting.add(user)
      const l = waiting[0]
      if (!l) {
        slot--
        continue
      }
      counts.set(l.user, (counts.get(l.user) ?? 0) + 1)
      l.started = Date.now()
      l.state = 'starting'
      this.event(l.id, l.state)
      this.usage.record(l.user, l.id, l.state, undefined, l.started - l.created, l.attempt)
      this.db.prepare('UPDATE environments SET runs=runs+1 WHERE id=?').run(l.id)
      l.box = this.create(this.archives.path(l.id))
      const restore = !!this.row(l.id).bytes
      const boot = l.box.start(restore)
      l.busy = boot
      void boot.then(
        () => {
          if (l.state !== 'starting') return
          l.busy = undefined
          l.state = 'running'
          l.dirty = !restore
          this.event(l.id, l.state)
        },
        () => this.cancel(l, 'startup failed'),
      )
    }
  }
  private lease(id: string, token: string) {
    const l = this.leases.get(id)
    if (!l || l.token !== token || l.state === 'stopping' || this.expired(l)) throw new Denied('Workspace lease ended')
    l.until = Date.now() + 60000
    return l
  }
  renew(id: string, token: string) {
    return this.lease(id, token).state
  }
  async call(id: string, token: string, op: WorkspaceOperation | { op: 'save' }) {
    const l = this.lease(id, token)
    if (l.state !== 'running' || l.busy || !l.box) throw new Denied('Workspace unavailable or busy')
    if (op.op !== 'save' && op.op !== 'read') l.dirty = true
    try {
      const work = op.op === 'save' ? this.save(l) : l.box.execute(op)
      l.busy = work
      const result = await work
      this.lease(id, token)
      return result
    } catch (error) {
      this.cancel(l, 'operation failed')
      throw error
    } finally {
      l.busy = undefined
    }
  }
  private async save(l: Lease) {
    if (!l.dirty || !l.box) return true
    const { bytes, files, digest } = await l.box.save(this.archives.staging(l.id))
    if (l.state !== 'running' || this.expired(l)) throw new Denied('Workspace lease ended')
    this.archives.commit(l.id, digest, bytes, files)
    l.dirty = false
    return true
  }
  async close(id: string, token: string, discard = false) {
    const l = this.lease(id, token)
    if (!discard && l.state === 'running' && !l.busy && l.dirty) await this.call(id, token, { op: 'save' })
    await this.stop(l, discard ? 'aborted' : 'closed')
  }
  private cancel(l: Lease, reason: string) {
    void this.stop(l, reason).catch(() => console.error('Orbit sandbox cleanup pending', l.id))
  }
  private stop(l: Lease, reason: string, actor?: string): Promise<void> {
    if (l.stopping) return l.stopping
    l.state = 'stopping'
    l.stopping = Promise.resolve()
      .then(async () => {
        await l.box?.destroy()
        await l.busy?.catch(() => {})
        const duration = l.started ? Date.now() - l.started : 0
        this.usage.record(l.user, l.id, reason, actor, duration, l.attempt)
        this.event(l.id, reason)
        this.db.prepare('UPDATE environments SET runtimeMs=runtimeMs+? WHERE id=?').run(duration, l.id)
        this.leases.delete(l.id)
        this.schedule()
      })
      .catch((err: unknown) => {
        l.stopping = undefined
        throw err
      })
    return l.stopping
  }
  private expired(l: Lease) {
    return l.until <= Date.now() || Date.now() - l.created >= this.config.maxMs
  }
  sweep() {
    for (const l of this.leases.values()) if (this.expired(l) || l.state === 'stopping') this.cancel(l, 'expired')
  }
  expire() {
    const cutoff = Date.now() - 86400000 * this.config.retentionDays
    this.usage.expire(cutoff)
    for (const row of this.db.prepare('SELECT id FROM environments WHERE updated < ?').all(cutoff)) {
      const id = String(row.id)
      if (!this.leases.has(id)) this.remove(id)
    }
  }
  private remove(id: string) {
    if (this.leases.has(id)) throw new Denied('Stop the workspace before deleting it')
    this.archives.remove(id)
  }
  setQuota(user: string, quota: UserQuota | null, actor: string) {
    if (
      !user ||
      !actor ||
      (quota !== null &&
        (!Number.isSafeInteger(quota?.concurrency) ||
          quota.concurrency < 1 ||
          quota.concurrency > this.config.slots ||
          !Number.isSafeInteger(quota?.workspaces) ||
          quota.workspaces < 1 ||
          quota.workspaces > this.config.maxWorkspaces))
    )
      throw new Denied('Invalid execution limits')
    this.usage.setQuota(user, quota, actor)
    this.schedule()
  }
  async manage(id: string, owner: string | undefined, action: 'stop' | 'delete' | 'block' | 'allow', actor = owner) {
    if (action === 'allow' || action === 'block') {
      if (owner !== undefined || !id) throw new Denied('Administrator required')
      const block = action === 'block'
      this.db
        .prepare(block ? 'INSERT OR IGNORE INTO blocked(user) VALUES(?)' : 'DELETE FROM blocked WHERE user=?')
        .run(id)
      this.usage.record(id, null, action, actor)
      if (block)
        await Promise.all([...this.leases.values()].filter((l) => l.user === id).map((l) => this.stop(l, 'blocked')))
      return
    }
    const user = String(this.row(id, owner).user)
    if (action === 'delete') {
      this.remove(id)
      this.usage.record(user, id, 'delete', actor)
    } else if (action === 'stop') {
      const l = this.leases.get(id)
      if (l) await this.stop(l, 'stopped', actor)
    }
  }
  download(id: string, user: string) {
    if (this.blocked(user) || !this.validArchive(id, Number(this.row(id, user).bytes)))
      throw new Denied('No saved files')
    this.usage.record(user, id, 'download', user)
    return this.archives.path(id)
  }
  status(owner?: string): WorkerStatus {
    const { runtime, image, slots, memoryMB, cpus, storageMB, retentionDays } = this.config
    const { concurrency: perUser, workspaces: perUserWorkspaces } = this.usage.limits(owner ?? '')
    const rows = this.db
      .prepare('SELECT * FROM environments WHERE (? IS NULL OR user=?) ORDER BY updated DESC')
      .all(owner ?? null, owner ?? null)
    const blocked = new Set(
      this.db
        .prepare('SELECT user FROM blocked')
        .all()
        .map((row) => String(row.user)),
    )
    const environments = rows.map((row) => {
      const l = this.leases.get(String(row.id))
      return {
        ...row,
        files: owner ? JSON.parse(String(row.files)) : [],
        blocked: blocked.has(String(row.user)),
        state: l?.state ?? 'suspended',
        started: l?.started ?? null,
      } as Environment
    })
    const blockedUsers = owner === undefined ? [...blocked] : []
    return {
      draining: this.draining,
      runtime,
      image,
      slots,
      memoryMB,
      cpus,
      storageMB,
      perUser,
      perUserWorkspaces,
      retentionDays,
      environments,
      blockedUsers,
      ...this.usage.report(owner),
    }
  }
  async shutdown() {
    this.closing = true
    await Promise.all([...this.leases.values()].map((l) => this.stop(l, 'interrupted')))
    this.db.close()
  }
}
