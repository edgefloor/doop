import { pruneReplays } from './replayStore.ts'
import { desc, gt, lt, or, sql } from 'drizzle-orm'
import { db } from '../db/index.ts'
import { orbitDiagnostics as table } from '../db/schema.ts'
import { type Attempt, keepAttempts, retentionMs, persistAttempts } from './diagnostics.ts'

// Coalesce a busy tool stream into one bounded snapshot per second.
// Serialise batches so an earlier flush can never overwrite a later receipt.
const dirty = new Map<string, Attempt>()
let writing = Promise.resolve()
let timer: ReturnType<typeof setTimeout> | undefined
let pruneAt = 0

function queue(attempt: Attempt, delay = 1000) {
  dirty.set(attempt.id, attempt)
  if (dirty.size > keepAttempts) dirty.delete(dirty.keys().next().value!)
  timer ??= setTimeout(flushDiagnostics, delay).unref()
}

export function flushDiagnostics() {
  clearTimeout(timer)
  timer = undefined
  writing = writing
    .then(async () => {
      const now = Date.now()
      const batch = [...dirty.values()]
      const rows = batch.map(({ id, provider, start, events }) => ({
        id,
        provider,
        started: start,
        events: JSON.stringify(events),
      }))
      dirty.clear()
      if (rows.length) {
        try {
          await db
            .insert(table)
            .values(rows)
            .onConflictDoUpdate({ target: table.id, set: { events: sql`excluded.events` } })
        } catch (error) {
          for (const attempt of batch)
            if (attempt.start > now - retentionMs && !dirty.has(attempt.id) && dirty.size < keepAttempts)
              queue(attempt, 10000)
          throw error
        }
      }
      if (now >= pruneAt || rows.length) {
        await db
          .delete(table)
          .where(
            or(
              lt(table.started, now - retentionMs),
              sql`${table.id} in (select id from ${table} order by started desc, id desc offset ${keepAttempts})`,
            ),
          )
        if (now >= pruneAt) await pruneReplays(now)
        pruneAt = now + 3600000
      }
    })
    .catch(() => {
      console.warn('[orbit] could not persist diagnostics')
    })
  return writing
}

export function startDiagnostics() {
  persistAttempts(queue)
  void flushDiagnostics()
  setInterval(flushDiagnostics, 3600000).unref()
}

export async function savedAttempts(current: Attempt[]) {
  const rows = await db
    .select()
    .from(table)
    .where(gt(table.started, Date.now() - retentionMs))
    .orderBy(desc(table.started))
    .limit(keepAttempts)
  const traces = new Map<string, Attempt>()
  for (const row of rows)
    traces.set(row.id, { id: row.id, start: row.started, provider: row.provider, events: JSON.parse(row.events) })
  for (const attempt of current) traces.set(attempt.id, attempt)
  return [...traces.values()].sort((a, b) => b.start - a.start).slice(0, keepAttempts)
}
