// Offline copy for both backups and restores. The destination must be new.
// A worker may only be pointed at the copy once every referenced file verifies.
import { backup, DatabaseSync } from 'node:sqlite'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { archivePath, verifyArchive } from './archives.ts'

export async function copyStore(from: string, to: string) {
  const stage = resolve(to) + '.partial-' + randomUUID()
  const source = new DatabaseSync(join(from, 'environments.sqlite'), { readOnly: true })
  try {
    await mkdir(stage, { mode: 0o700 })
    const file = join(stage, 'environments.sqlite')
    await backup(source, file)
    await chmod(file, 0o600)
    const snapshot = new DatabaseSync(file)
    try {
      if (snapshot.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
        throw new Error('Invalid worker database')
      if (!snapshot.prepare("SELECT 1 FROM pragma_table_info('environments') WHERE name='digest'").get())
        snapshot.exec("ALTER TABLE environments ADD COLUMN digest TEXT NOT NULL DEFAULT ''")
      if (snapshot.prepare("SELECT 1 FROM environments WHERE lastEvent IN ('running','queued','starting')").get())
        throw new Error('Drain and stop the worker before copying its store')
      let count = 0
      for (const row of snapshot.prepare('SELECT id,bytes,digest FROM environments WHERE bytes > 0').all()) {
        const id = String(row.id)
        const digest = String(row.digest)
        const path = archivePath(stage, id, digest)
        await copyFile(archivePath(from, id, digest), path)
        await chmod(path, 0o600)
        const verified = await verifyArchive(path, Number(row.bytes), digest)
        if (!digest) {
          await rename(path, archivePath(stage, id, verified))
          snapshot.prepare('UPDATE environments SET digest=? WHERE id=?').run(verified, id)
        }
        count++
      }
      // Never replace an existing destination, including an empty mount point.
      await mkdir(to, { mode: 0o700 })
      await rename(stage, to)
      return count
    } finally {
      snapshot.close()
    }
  } finally {
    source.close()
    await rm(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to) throw new Error('Usage: node snapshot.ts SOURCE_DIR NEW_DESTINATION_DIR')
  console.log('Verified and copied saved workspaces:', await copyStore(from, to))
}
