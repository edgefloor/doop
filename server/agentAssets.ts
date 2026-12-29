import { frameExportSize } from '../shared/frameRotation.ts'
import sharp from 'sharp'
import {
  DEFAULT_EXPORT_SCALE,
  exportPixelSize,
  fitExportScale,
  fullFrameRenderScale,
  parseExportScale,
} from '../shared/exportScale.ts'
import type { Frame } from '../shared/types.ts'
import * as assets from './assets.ts'
import { uploadCap } from './entitlements.ts'
import { env } from './env.ts'

export async function uploadImage(
  canvasId: string,
  ownerId: string | undefined,
  uploadedBy: string,
  input: { bytes?: Buffer; data?: string; source_url?: string; preview?: boolean },
) {
  try {
    const cap = uploadCap({ canvasId, userId: ownerId })
    const buf =
      input.bytes ??
      (input.data
        ? Buffer.from(input.data.replace(/^data:[^,]*;base64,/, ''), 'base64')
        : await assets.fetchRemote(input.source_url!, cap.bytes))
    const asset = await assets.createAsset(buf, { canvasId, ownerId, uploadedBy }, cap)
    const url = `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`
    // A vision run can judge the image from the bytes already in hand.
    // Preview failure leaves the successful upload usable.
    const preview =
      input.preview && assets.isDescribableImage(asset.mime)
        ? await sharp(buf, { limitInputPixels: 64_000_000, animated: false })
            .autoOrient()
            .resize(420, 420, { fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#eeeeee' })
            .jpeg({ quality: 84 })
            .timeout({ seconds: 3 })
            .toBuffer()
            .catch(() => undefined)
        : undefined
    return {
      ok: true as const,
      ...(preview && { preview }),
      data: {
        ok: true,
        asset_id: asset.id,
        url,
        mime: asset.mime,
        size_bytes: asset.size,
        usage: `<img src="${url}" alt="">`,
        note: 'Permanent public URL — safe to reference in any frame on any canvas.',
      },
    }
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : 'upload failed' }
  }
}

export function exportFrameImage(f: Frame, format?: 'jpg' | 'png', quality?: number, scale?: number) {
  const ext = format === 'jpg' ? 'jpg' : 'png'
  const q = ext === 'jpg' ? `&quality=${quality ?? 90}` : ''
  const size = frameExportSize(f)
  const requested = fitExportScale(size, parseExportScale(scale ?? DEFAULT_EXPORT_SCALE) ?? DEFAULT_EXPORT_SCALE)
  const density = fullFrameRenderScale(size, requested)
  const pixels = exportPixelSize(size, density)
  return {
    image_url: `${env.BETTER_AUTH_URL}/i/${f.id}.${ext}?scale=${requested}${q}`,
    download_url: `${env.BETTER_AUTH_URL}/i/${f.id}.${ext}?scale=${requested}${q}&download`,
    scale: density,
    width: pixels.width,
    height: pixels.height,
    note: 'Public URL, no auth needed. To publish: fetch the URL and upload the bytes to the target platform (e.g. WordPress POST /wp/v2/media), or hotlink it directly — it always shows the current design.',
  }
}
