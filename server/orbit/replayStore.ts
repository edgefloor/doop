import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import { lt } from 'drizzle-orm'
import { env, hasPrivateEncryptionKey } from '../env.ts'
import { db } from '../db/index.ts'
import { orbitReplays } from '../db/schema.ts'
import { seal, isSealed, open } from '../secretBox.ts'
import { recordRun, type ReplaySeed } from './replay.ts'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
export const replayRetention = 7 * 86400000

export function beginReplay(attempt: string, userId: string, seed: () => Omit<ReplaySeed, 'userId'>) {
  if (!userId || env.TONDO_HOSTED || userId !== env.TONDO_ORBIT_REPLAY_USER_ID) return
  if (!hasPrivateEncryptionKey()) {
    console.warn('[orbit] private replay disabled without encryption')
    return
  }
  try {
    const context = seed()
    const canvasId = context.canvas.id
    const started = Date.now()
    return recordRun(attempt, { ...context, userId }, async (part, events) => {
      const packed = await compress(
        '{"attempt":' + JSON.stringify(attempt) + ',"part":' + part + ',"events":' + events + '}',
        { level: 1 },
      )
      const payload = seal(packed.toString('base64'))
      if (!isSealed(payload)) throw new Error('Replay encryption unavailable')
      await db.insert(orbitReplays).values({ attempt, canvasId, started, part, payload })
    })
  } catch {
    console.warn('[orbit] private replay unavailable', attempt)
  }
}

export async function readPart(row: { attempt: string; part: number; payload: string }) {
  if (!isSealed(row.payload)) throw new Error('Unsealed replay')
  const { attempt, part, events } = JSON.parse((await decompress(Buffer.from(open(row.payload), 'base64'))).toString())
  if (attempt !== row.attempt || part !== row.part || !Array.isArray(events)) throw new Error('Invalid replay part')
  return events
}

export async function pruneReplays(now: number) {
  await db.delete(orbitReplays).where(lt(orbitReplays.started, now - replayRetention))
}
