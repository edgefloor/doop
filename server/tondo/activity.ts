import { desc, eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db, type Db } from '../db/index.ts'
import { user } from '../db/auth-schema.ts'
import { teamActivity as events } from '../db/teams.ts'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Write with the mutation. Do not store credentials, invite tokens or private canvas names. */
export async function recordActivity(tx: Tx, workspaceId: string, actorId: string, action: string, detail: string) {
  await tx.insert(events).values({ id: nanoid(), workspaceId, actorId, action, detail, createdAt: Date.now() })
}

export function recentActivity(workspaceId: string) {
  return db
    .select({
      id: events.id,
      actor: user.name,
      action: events.action,
      detail: events.detail,
      createdAt: events.createdAt,
    })
    .from(events)
    .leftJoin(user, eq(user.id, events.actorId))
    .where(eq(events.workspaceId, workspaceId))
    .orderBy(desc(events.createdAt), desc(events.id))
    .limit(50)
}
