import { index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'
import type { BrandContent } from '../../../shared/brands.ts'
import type { ResourceVisibility } from '../../../shared/tondoResources.ts'

// A version is inserted once. Two editors publishing from the same base
// contend for the same primary key, so neither can replace the other's work.
export const brandVersions = pgTable(
  'brand_versions',
  {
    id: text('id').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    visibility: text('visibility').$type<ResourceVisibility>().notNull(),
    ownerId: text('owner_id').notNull(),
    workspaceId: text('workspace_id'),
    content: jsonb('content').$type<BrandContent>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.version] }), index('brand_scope').on(t.workspaceId, t.visibility, t.ownerId)],
)

export const brandLinks = pgTable('brand_links', {
  canvasId: text('canvas_id').primaryKey(),
  kitId: text('kit_id').notNull(),
  version: integer('version').notNull(),
  components: jsonb('components').$type<{ name: string; id: string; rev: number }[]>().notNull(),
  guideHash: text('guide_hash').notNull(),
})

// A positive version pins a kit image. Version zero pins an applied canvas
// copy, including independent copies that have no brand link.
export const brandAssetRefs = pgTable(
  'brand_asset_refs',
  {
    assetId: text('asset_id').notNull(),
    resourceId: text('resource_id').notNull(),
    version: integer('version').notNull(),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.resourceId, t.version] })],
)
