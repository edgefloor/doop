import { bigint, index, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'

export const seatPriorities = pgTable(
  'whop_seat_priorities',
  {
    workspaceId: text('workspace_id').notNull(),
    userId: text('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
)

export const ownershipOffers = pgTable('whop_ownership_offers', {
  workspaceId: text('workspace_id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  userId: text('user_id').notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
})

export const teamActivity = pgTable(
  'whop_team_activity',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    detail: text('detail').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('whop_activity_by_team').on(t.workspaceId, t.createdAt)],
)
