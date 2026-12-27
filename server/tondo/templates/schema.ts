import { index, integer, jsonb, pgTable, primaryKey, text, boolean } from 'drizzle-orm/pg-core'
import type { TemplateSummary } from '../../../shared/tondoTemplates.ts'
import type { ResourceVisibility } from '../../../shared/tondoResources.ts'
import type { Canvas } from '../../../shared/types.ts'
import type { AssetMeta } from '../../assets.ts'

/** One immutable publication. Catalog queries never select the design or file manifest. */
export const templateVersions = pgTable(
  'tondo_template_versions',
  {
    id: text('id').notNull(),
    version: integer('version').notNull(),
    publisher: text('publisher').notNull(),
    workspaceId: text('workspace_id'),
    visibility: text('visibility').$type<ResourceVisibility>().notNull(),
    name: text('name').notNull(),
    details: jsonb('details')
      .$type<Omit<TemplateSummary, 'id' | 'version' | 'visibility' | 'name' | 'canPublish'>>()
      .notNull(),
    design: jsonb('design').$type<Canvas>().notNull(),
    files: jsonb('files').$type<AssetMeta[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.version] }),
    index('tondo_template_scope').on(t.visibility, t.workspaceId, t.publisher),
  ],
)

export const templateCopies = pgTable(
  'tondo_template_copies',
  {
    userId: text('user_id').notNull(),
    workspace: text('workspace').notNull(),
    requestId: text('request_id').notNull(),
    input: text('input').notNull(),
    canvasId: text('canvas_id').notNull(),
    ready: boolean('ready').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspace, t.requestId] })],
)
