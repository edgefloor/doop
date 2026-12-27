import { createHmac } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import type { BrandContent } from '../../../shared/brands.ts'
import { canvasesAllowing } from '../../access.ts'
import { getAsset, storeInlineAssets } from '../../assets.ts'
import { db } from '../../db/index.ts'
import { assets, canvases } from '../../db/schema.ts'
import { env } from '../../env.ts'
import type { CatalogMember } from '../catalog.ts'
import { brandAssetRefs as refs, brandVersions as kits } from './schema.ts'
import { brandUploads } from './uploads.ts'
import { visible } from './visibility.ts'
import { BrandError } from './errors.ts'

async function images(ids: string[]) {
  if (!ids.length) return []
  const rows = await db
    .select({
      id: assets.id,
      ext: assets.ext,
      mime: assets.mime,
      size: assets.size,
      canvasId: assets.canvasId,
      ownerId: assets.ownerId,
      workspaceId: canvases.workspaceId,
      uploadWorkspaceId: brandUploads.workspaceId,
    })
    .from(assets)
    .leftJoin(canvases, eq(canvases.id, assets.canvasId))
    .leftJoin(brandUploads, eq(brandUploads.assetId, assets.id))
    .where(inArray(assets.id, ids))
  return rows.filter((row) => row.mime.startsWith('image/'))
}

// Used when publishing or extracting. Knowledge of an asset ID alone never
// grants permission, even on a self-hosted server serving /a/ publicly.
export async function readableImages(member: CatalogMember, ids: string[]) {
  if (!ids.length) return []
  const rows = await images(ids)
  const published = await db
    .selectDistinct({ id: refs.assetId })
    .from(refs)
    .innerJoin(kits, and(eq(kits.id, refs.resourceId), eq(kits.version, refs.version)))
    .where(and(visible(member), inArray(refs.assetId, ids)))
  const granted = new Set(published.map((row) => row.id))
  const sourceIds = rows.flatMap((row) =>
    row.canvasId && row.workspaceId === member.workspaceId ? [row.canvasId] : [],
  )
  const allowed = await canvasesAllowing(member.userId, [...new Set(sourceIds)])
  return rows.filter(
    (row) =>
      granted.has(row.id) ||
      (row.canvasId
        ? allowed.has(row.canvasId)
        : row.uploadWorkspaceId === member.workspaceId && row.ownerId === member.userId),
  )
}

function copyId(canvasId: string, id: string) {
  return createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(JSON.stringify(['brand-image', canvasId, id]))
    .digest('base64url')
}

// Publication grants readers the listed images, never the source canvas.
// A destination gets its own immutable image so hosted frame tickets bind to
// the right canvas. The same image can be reused on retries and kit updates.
export async function kitImages(content: BrandContent, destination: string, publisher?: CatalogMember) {
  const ids = [...new Set([...content.logos, ...content.assets].map((item) => item.assetId))]
  const rows = publisher ? await readableImages(publisher, ids) : await images(ids)
  if (rows.length !== ids.length) throw new BrandError(403, 'A brand image is unavailable')
  if (rows.reduce((total, row) => total + row.size, 0) > 50 * 1024 * 1024)
    throw new BrandError(400, 'Brand images must total 50 MB or less')
  const urls = new Map<string, string>()
  for (const row of rows) urls.set(row.id, `${env.BETTER_AUTH_URL}/a/${copyId(destination, row.id)}.${row.ext}`)
  async function materialize(ownerId: string, uploadedBy: string) {
    for (const row of rows) {
      const file = await getAsset(row.id)
      if (!file) throw new BrandError(409, 'A brand image is missing')
      const id = copyId(destination, row.id)
      const asset = { ...file.meta, id }
      await storeInlineAssets(new Map([[id, { asset, buf: file.buf }]]), { canvasId: destination, ownerId, uploadedBy })
    }
  }
  return { urls, materialize, copyIds: rows.map((row) => copyId(destination, row.id)) }
}
