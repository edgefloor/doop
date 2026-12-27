import { pgTable, text } from 'drizzle-orm/pg-core'

// A kit upload starts in the uploader's private picker, even if they have
// no canvases yet. Published versions grant read access separately.
export const brandUploads = pgTable('brand_uploads', {
  assetId: text('asset_id').primaryKey(),
  workspaceId: text('workspace_id'),
  name: text('name').notNull(),
})
export const brandUploadPrefix = 'brand_upload_'
