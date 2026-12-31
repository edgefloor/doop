import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { exportPixelSize } from '../shared/exportScale.ts'
import { parseStageEdge, stageScale, type StageEdge } from '../shared/stagePreview.ts'
import type { Frame } from '../shared/types.ts'
import { env } from './env.ts'
import * as storage from './storage.ts'

// One complete, uncropped image per frame across zoom levels and restarts.
// Dashboard thumbnails can crop a tall design, so never use one here.
export const stageKey = (id: string) => `thumb/stage_${id}.bin`

// Two bytes of edge, a SHA-256 digest and the original JPEG. Bind the bytes
// to the actual composed document, including nested components and styles.
// A partial or overlapping disk write is a cache miss. Expire daily for
// external resources whose content can change without an edit.
const HEADER = 2 + 32

export async function stageImage(
  frame: Frame,
  edge: StageEdge,
  draw: () => Promise<Buffer>,
  canPersist: () => boolean,
): Promise<Buffer> {
  const key = stageKey(frame.id)
  const day = new Date().toISOString().slice(0, 10)
  const source = createHash('sha256')
    .update(JSON.stringify([day, env.BETTER_AUTH_URL, frame.canvasId, frame.width, frame.height, frame.updatedAt]))
    .update(frame.html)
  const digest = (size: number, buf: Buffer) => source.copy().update(String(size)).update(buf).digest()
  try {
    const stored = await storage.getObject(key)
    if (stored && stored.length > HEADER) {
      const size = parseStageEdge(String(stored.readUInt16BE()))
      const jpeg = stored.subarray(HEADER)
      if (size && size >= edge && digest(size, jpeg).equals(stored.subarray(2, HEADER))) {
        const scale = stageScale(frame, edge)
        if (stageScale(frame, size) === scale) return jpeg
        const { width, height } = exportPixelSize(frame, scale)
        return await sharp(jpeg).resize(width, height, { fit: 'fill' }).jpeg({ quality: 93 }).toBuffer()
      }
    }
  } catch (error) {
    console.warn(`Stage preview read failed for ${frame.id}`, error)
  }
  const jpeg = await draw()
  if (canPersist()) {
    const header = Buffer.alloc(HEADER)
    header.writeUInt16BE(edge)
    digest(edge, jpeg).copy(header, 2)
    try {
      await storage.putObject(key, Buffer.concat([header, jpeg]), 'application/octet-stream')
      if (!canPersist()) await storage.deleteObject(key)
    } catch (error) {
      console.warn(`Stage preview write failed for ${frame.id}`, error)
    }
  }
  return jpeg
}
