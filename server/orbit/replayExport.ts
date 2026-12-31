import { open, unlink } from 'node:fs/promises'
import { and, eq, gt } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { orbitReplays as table } from '../db/schema.ts'
import { readPart, replayRetention } from './replayStore.ts'

// Decrypt one chunk at a time. Reject gaps and unfinished recordings by
// default. For a crash, an explicitly requested prefix can still be useful.
export async function exportReplay(
  db: Pick<NodePgDatabase, 'select'>,
  attempt: string,
  filename: string,
  partial = false,
) {
  const file = await open(filename, 'wx', 0o600)
  const recent = gt(table.started, Date.now() - replayRetention)
  try {
    await file.writeFile('[')
    let ended = false
    let time = 0
    for (let part = 0; !ended; part++) {
      const [row] = await db
        .select()
        .from(table)
        .where(and(recent, eq(table.attempt, attempt), eq(table.part, part)))
      if (!row) {
        if (!partial || !part) throw new Error('Run missing, still recording or incomplete')
        await file.writeFile(',' + JSON.stringify({ kind: 'incomplete', t: time }))
        break
      }
      const events = await readPart(row)
      if (!events.length || (!part && events[0]?.kind !== 'start')) throw new Error('Missing replay start')
      const last = events.at(-1)
      time = last.t
      ended = last.kind === 'end'
      await file.writeFile((part ? ',' : '') + JSON.stringify(events).slice(1, -1))
      if (partial && last.kind === 'incomplete') break
    }
    await file.writeFile(']')
    return ended
  } catch (error) {
    await unlink(filename)
    throw error
  } finally {
    await file.close()
  }
}
