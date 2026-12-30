import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readdirSync, rmSync, closeSync, openSync, fsyncSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const key = /^[0-9a-f]{64}$/

export function archivePath(data: string, id: string, digest: string) {
  if (!key.test(id) || (digest && !key.test(digest))) throw new Error('Invalid workspace checkpoint')
  return join(data, id + (digest ? '.' + digest : '') + '.tar')
}

export async function verifyArchive(file: string, bytes: number, digest: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || !bytes || stat.size !== bytes) throw new Error('Invalid workspace archive size')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const actual = hash.digest('hex')
  if (digest && digest !== actual) throw new Error('Workspace archive checksum mismatch')
  return actual
}

// A lease has one staging file. SQLite points at the last committed immutable
// archive. A crash on either side of UPDATE leaves that row usable.
export class Archives {
  private db: DatabaseSync
  private data: string
  constructor(db: DatabaseSync, data: string) {
    this.db = db
    this.data = data
    if (!db.prepare("SELECT 1 FROM pragma_table_info('environments') WHERE name='digest'").get())
      db.exec("ALTER TABLE environments ADD COLUMN digest TEXT NOT NULL DEFAULT ''")
    const known = new Set<string>()
    const live = new Set<string>()
    for (const row of db.prepare('SELECT id,digest FROM environments').all()) {
      known.add(String(row.id))
      live.add(archivePath(data, String(row.id), String(row.digest)))
    }
    for (const name of readdirSync(data)) {
      if (!known.has(name.slice(0, 64))) continue
      if (!/^[0-9a-f]{64}(?:\.[0-9a-f]{64})?\.tar(?:\.partial)?$/.test(name)) continue
      const path = join(data, name)
      if (!live.has(path)) rmSync(path, { force: true })
    }
  }
  path(id: string) {
    const row = this.db.prepare('SELECT digest FROM environments WHERE id=?').get(id)
    if (!row) throw new Error('Workspace unavailable')
    return archivePath(this.data, id, String(row.digest))
  }
  staging(id: string) {
    return archivePath(this.data, id, '') + '.partial'
  }
  commit(id: string, digest: string, bytes: number, files: string[]) {
    const previous = this.path(id)
    const next = archivePath(this.data, id, digest)
    if (!digest || !bytes || lstatSync(this.staging(id)).size !== bytes)
      throw new Error('Incomplete workspace checkpoint')
    renameSync(this.staging(id), next)
    const directory = openSync(this.data, 'r')
    try {
      fsyncSync(directory)
    } finally {
      closeSync(directory)
    }
    this.db
      .prepare('UPDATE environments SET bytes=?, files=?, updated=?, digest=? WHERE id=?')
      .run(bytes, JSON.stringify(files), Date.now(), digest, id)
    if (previous !== next) rmSync(previous, { force: true })
  }
  remove(id: string) {
    const path = this.path(id)
    this.db.prepare('DELETE FROM environments WHERE id=?').run(id)
    rmSync(path, { force: true })
    rmSync(this.staging(id), { force: true })
  }
}
