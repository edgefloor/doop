import type express from 'express'
import { and, desc, eq, inArray, isNull, like, or } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { getAsset, imageType, storeInlineAssets, type AssetMeta } from '../../assets.ts'
import { db } from '../../db/index.ts'
import { assets } from '../../db/schema.ts'
import { uploadCap } from '../../entitlements.ts'
import { rateLimiter } from '../../rateLimit.ts'
import { brandUploads, brandUploadPrefix } from './uploads.ts'
import type { ResourceVersion } from '../../../shared/tondoResources.ts'
import type { CatalogMember } from '../catalog.ts'
import { BrandError } from './errors.ts'
import { brandService } from './service.ts'

// Knowing a file id does not imply access. A publication grants only its listed images.
export async function brandImage(member: CatalogMember, kit: ResourceVersion, assetId: string) {
  const { content } = await brandService.read(member, kit)
  const listed = [...content.logos, ...content.assets].find((file) => file.assetId === assetId)
  const file = listed && (await getAsset(assetId))
  if (!file || !file.meta.mime.startsWith('image/')) throw new BrandError(404, 'Brand image unavailable.')
  return { ...file, name: listed.name }
}

const uploads = rateLimiter({ limit: 30, windowMs: 60_000 })
function uploadUrl(who: CatalogMember, id: string) {
  return (
    '/api/tondo/brands/uploads/' + id + (who.workspaceId ? '?workspaceId=' + encodeURIComponent(who.workspaceId) : '')
  )
}

function ownUpload(who: CatalogMember) {
  return and(
    eq(assets.ownerId, who.userId),
    eq(brandUploads.assetId, assets.id),
    who.workspaceId ? eq(brandUploads.workspaceId, who.workspaceId) : isNull(brandUploads.workspaceId),
  )
}

export function sendImage(res: express.Response, file: { meta: AssetMeta; buf: Buffer }) {
  res.set('X-Content-Type-Options', 'nosniff')
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
  res.type(file.meta.mime).send(file.buf)
}

export async function images(who: CatalogMember, sources: { id: string; name: string }[]) {
  const names = new Map(sources.map((c) => [c.id, c.name]))
  const rows = await db
    .select({
      id: assets.id,
      ext: assets.ext,
      canvas: assets.canvasId,
      description: assets.description,
      upload: brandUploads.name,
    })
    .from(assets)
    .leftJoin(brandUploads, eq(brandUploads.assetId, assets.id))
    .where(and(or(inArray(assets.canvasId, [...names.keys()]), ownUpload(who)), like(assets.mime, 'image/%')))
    .orderBy(desc(assets.createdAt))
    .limit(500)
  return rows.map(({ id, ext, canvas, description, upload }) => ({
    id,
    name: upload || description?.slice(0, 80) || (names.get(canvas!) + ' · ' + id).slice(0, 80),
    url: upload ? uploadUrl(who, id) : '/a/' + id + '.' + ext,
  }))
}

export async function uploadImage(
  who: CatalogMember,
  uploadedBy: string,
  filename: string | undefined,
  bytes: unknown,
) {
  if (!uploads.take(who.userId)) throw new BrandError(429, 'Too many uploads. Try again in a minute.')
  if (!Buffer.isBuffer(bytes)) throw new BrandError(400, 'An image file is required.')
  const cap = uploadCap({ userId: who.userId })
  if (bytes.length > cap.bytes) throw new BrandError(413, cap.message(bytes.length))
  const type = imageType(bytes)
  if (!type) throw new BrandError(400, 'Choose a PNG, JPEG, WebP, AVIF, GIF or SVG image.')
  let name: string
  try {
    name =
      decodeURIComponent(filename ?? '')
        .replace(/[/\\\p{Cc}]/gu, ' ')
        .trim()
        .slice(0, 80) || 'Image'
  } catch {
    throw new BrandError(400, 'Invalid file name.')
  }
  const id = brandUploadPrefix + nanoid()
  const asset = { id, ...type, size: bytes.length }
  await storeInlineAssets(new Map([[id, { asset, buf: bytes }]]), { ownerId: who.userId, uploadedBy })
  await db.insert(brandUploads).values({ assetId: id, workspaceId: who.workspaceId, name })
  return { id, name, url: uploadUrl(who, id) }
}

export async function readUpload(who: CatalogMember, fileId: string) {
  const [row] = await db
    .select({ id: assets.id })
    .from(assets)
    .innerJoin(brandUploads, eq(brandUploads.assetId, assets.id))
    .where(and(eq(assets.id, fileId), ownUpload(who)))
  const file = row && (await getAsset(row.id))
  if (!file) throw new BrandError(404, 'Brand image unavailable.')
  return file
}
