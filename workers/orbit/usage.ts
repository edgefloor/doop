import { availableParallelism, freemem } from 'node:os'
import { statfsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { ExecutionEvent, UserQuota } from '../../shared/orbitExecution.ts'
import type { WorkerConfig } from './config.ts'

// Keep aggregate policy separate from the files. A user cannot reset a quota
// or erase an administrative action by deleting their last workspace.
export class WorkerUsage {
  private db: DatabaseSync
  private config: WorkerConfig
  constructor(db: DatabaseSync, config: WorkerConfig) {
    this.db = db
    this.config = config
    db.exec(`CREATE TABLE IF NOT EXISTS quotas(user TEXT PRIMARY KEY, concurrency INTEGER, workspaces INTEGER);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, at INTEGER, user TEXT, environment TEXT, action TEXT, actor TEXT, duration INTEGER);
      CREATE INDEX IF NOT EXISTS events_user ON events(user, seq);
      CREATE TRIGGER IF NOT EXISTS bound_events AFTER INSERT ON events BEGIN
        DELETE FROM events WHERE seq <= NEW.seq - 10000;
      END;`)
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='attempt'").get())
      this.db.exec('ALTER TABLE events ADD COLUMN attempt TEXT')
  }
  limits(user: string): UserQuota {
    const row = this.db.prepare('SELECT concurrency, workspaces FROM quotas WHERE user=?').get(user)
    const c = this.config
    return {
      concurrency: Math.min(c.slots, Number(row?.concurrency ?? c.perUser)),
      workspaces: Math.min(c.maxWorkspaces, Number(row?.workspaces ?? c.perUserWorkspaces)),
    }
  }
  setQuota(user: string, quota: UserQuota | null, actor: string) {
    if (quota === null) this.db.prepare('DELETE FROM quotas WHERE user=?').run(user)
    else {
      this.db
        .prepare('INSERT OR REPLACE INTO quotas(user, concurrency, workspaces) VALUES(?,?,?)')
        .run(user, quota.concurrency, quota.workspaces)
    }
    const { concurrency, workspaces } = this.limits(user)
    this.record(user, null, quota ? `limits ${concurrency}/${workspaces}` : 'limits reset', actor)
  }
  record(
    user: string,
    environment: string | null,
    action: string,
    actor?: string,
    duration?: number,
    attempt?: string,
  ) {
    this.db
      .prepare('INSERT INTO events(at,user,environment,action,actor,duration,attempt) VALUES(?,?,?,?,?,?,?)')
      .run(Date.now(), user, environment, action, actor ?? null, duration ?? null, attempt ?? null)
  }
  expire(cutoff: number) {
    this.db.prepare('DELETE FROM events WHERE at < ?').run(cutoff)
  }
  report(owner?: string) {
    const history = (owner === undefined
      ? this.db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT 100').all()
      : this.db
          .prepare(
            'SELECT seq,at,user,environment,action,NULL AS actor,duration FROM events WHERE user=? AND environment IS NOT NULL ORDER BY seq DESC LIMIT 50',
          )
          .all(owner)) as unknown as ExecutionEvent[]
    if (owner !== undefined) return { history }
    const fs = statfsSync(this.config.data)
    const quotas = this.db
      .prepare('SELECT user FROM quotas')
      .all()
      .map((row) => {
        const user = String(row.user)
        return { user, ...this.limits(user) }
      })
    return {
      history,
      quotas,
      capacity: {
        cpus: availableParallelism(),
        freeMemory: freemem(),
        freeDisk: fs.bavail * fs.bsize,
        maxWorkspaces: this.config.maxWorkspaces,
      },
    }
  }
}
