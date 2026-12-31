// Operator-only. Never put decrypted recordings in the web root, stdout or a log.
// Use a dedicated read connection so inspecting a run cannot run migrations.
import { exportReplay } from './replayExport.ts'
import { desc, gt } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { env } from '../env.ts'
import { orbitReplays as table } from '../db/schema.ts'
import { replayRetention } from './replayStore.ts'

const [command, attempt, filename, flag] = process.argv.slice(2)
if (!env.DATABASE_URL || env.TONDO_HOSTED) throw new Error('Requires self-hosted PostgreSQL')
const db = drizzle(env.DATABASE_URL)
const recent = gt(table.started, Date.now() - replayRetention)
try {
  if (command === 'list') {
    const rows = await db
      .selectDistinct({ attempt: table.attempt, canvas: table.canvasId, started: table.started })
      .from(table)
      .where(recent)
      .orderBy(desc(table.started))
    for (const row of rows) console.log(new Date(row.started).toISOString(), row.canvas, row.attempt)
  } else if (command === 'export' && attempt && filename) {
    const complete = await exportReplay(db, attempt, filename, flag === '--partial')
    if (!complete) console.warn('Only a prefix of this recording was available')
  } else throw new Error('Usage: replayCli.ts list | export ATTEMPT NEW_PRIVATE_FILE [--partial]')
} finally {
  await db.$client.end()
}
