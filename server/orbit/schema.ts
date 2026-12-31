import { bigint, index, integer, primaryKey, pgTable, text, type AnyPgColumn } from 'drizzle-orm/pg-core'

/** Bind to the core tables without importing the schema that exports these tables. */
export function orbitTables(canvas: AnyPgColumn, workspace: AnyPgColumn) {
  const projectInstructions = pgTable('orbit_project_instructions', {
    canvasId: text('canvas_id')
      .primaryKey()
      .references(() => canvas, { onDelete: 'cascade' }),
    // A project moved between organizations must never bring the old team's instructions along.
    workspaceId: text('workspace_id').references(() => workspace, { onDelete: 'cascade' }),
    text: text('text').notNull(),
  })
  const organizationInstructions = pgTable('orbit_organization_instructions', {
    workspaceId: text('workspace_id')
      .primaryKey()
      .references(() => workspace, { onDelete: 'cascade' }),
    text: text('text').notNull(),
  })
  const orbitSessions = pgTable(
    'orbit_sessions',
    {
      taskId: text('task_id').primaryKey(),
      canvasId: text('canvas_id')
        .notNull()
        .references(() => canvas, { onDelete: 'cascade' }),
      scope: text('scope').notNull(),
      snapshot: text('snapshot').notNull(),
    },
    (t) => [index('orbit_sessions_canvas').on(t.canvasId)],
  )
  const orbitDiagnostics = pgTable('orbit_diagnostics', {
    id: text('id').primaryKey(),
    started: bigint('started', { mode: 'number' }).notNull(),
    provider: text('provider').notNull(),
    events: text('events').notNull(),
  })
  const orbitReplays = pgTable(
    'orbit_replays',
    {
      attempt: text('attempt').notNull(),
      part: integer('part').notNull(),
      canvasId: text('canvas_id')
        .notNull()
        .references(() => canvas, { onDelete: 'cascade' }),
      started: bigint('started', { mode: 'number' }).notNull(),
      payload: text('payload').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.attempt, t.part] }),
      index('orbit_replays_started').on(t.started),
      index('orbit_replays_canvas').on(t.canvasId),
    ],
  )
  return { orbitReplays, projectInstructions, organizationInstructions, orbitSessions, orbitDiagnostics }
}
