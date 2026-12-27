import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import type { LearnDraft } from '../../../shared/learn.ts'

// A teaching grant is separate from the workspace role. In particular it must
// never confer the workspace admin's access to other people's canvases.
// Migration 0098 also ties this key to workspace_members with ON DELETE CASCADE.
// Importing the parent schema here would create a cycle through its re-export.
export const learnInstructors = pgTable(
  'learn_instructors',
  {
    workspaceId: text('workspace_id').notNull(),
    userId: text('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
)

export const learnLessons = pgTable(
  'learn_lessons',
  {
    slug: text('slug').primaryKey(),
    workspaceId: text('workspace_id'), // null only for platform publications
    draft: jsonb('draft').$type<LearnDraft>().notNull(),
    publishedVersion: integer('published_version'),
  },
  (t) => [index('learn_workspace').on(t.workspaceId)],
)

export const learnVersions = pgTable(
  'learn_versions',
  {
    slug: text('slug')
      .notNull()
      .references(() => learnLessons.slug),
    version: integer('version').notNull(),
    content: jsonb('content').$type<LearnDraft>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.slug, t.version] })],
)

export const learnAttempts = pgTable(
  'learn_attempts',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').notNull(),
    destination: text('destination').notNull(), // empty for self-hosted personal canvases
    slug: text('slug').notNull(),
    version: integer('version').notNull(),
    requestKey: text('request_key').notNull().unique(),
    startedAt: bigint('started_at', { mode: 'number' }).notNull(),
    canvasId: text('canvas_id').unique(), // null while creating the private copy
    checked: jsonb('checked').$type<number[]>().notNull().default([]),
    completed: boolean('completed').notNull().default(false),
  },
  (t) => [
    foreignKey({ columns: [t.slug, t.version], foreignColumns: [learnVersions.slug, learnVersions.version] }),
    index('learn_by_member').on(t.userId, t.destination, t.slug, t.id),
    index('learn_by_lesson').on(t.slug, t.userId),
    uniqueIndex('learn_pending')
      .on(t.userId, t.destination, t.slug)
      .where(sql`${t.canvasId} is null`),
  ],
)
