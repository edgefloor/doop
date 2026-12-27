import { and, eq, isNull, or } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { Canvas } from '../../../shared/types.ts'
import type { AssetMeta } from '../../assets.ts'
import { db } from '../../db/index.ts'
import { assets } from '../../db/schema.ts'
import { env } from '../../env.ts'
import { deleteObject, getObject, putObject } from '../../storage.ts'
import { TemplateError } from './access.ts'
import { checkContent, rewriteStrings } from './snapshot.ts'

const key = (file: AssetMeta) => file.id + '.' + file.ext

async function sourceFile(file: string, canvasId: string, userId: string) {
  const [assetId, ext] = file.split('.')
  const [row] = await db
    .select({ mime: assets.mime, ext: assets.ext })
    .from(assets)
    .where(
      and(
        eq(assets.id, assetId!),
        eq(assets.ext, ext!),
        or(eq(assets.canvasId, canvasId), and(isNull(assets.canvasId), eq(assets.ownerId, userId))),
      ),
    )
  return row
}

/** Pinned objects have no public asset row. Each launch creates new objects
 * and rows bound to the student's canvas, including files nested in CSS. */
export async function copyFiles(design: Canvas, userId: string, from: { canvasId: string } | { files: AssetMeta[] }) {
  const pinned = 'files' in from ? new Map(from.files.map((file) => [key(file), file])) : undefined
  const appOrigin = new URL(env.BETTER_AUTH_URL).origin
  const queue = new Map<string, string>()
  const files: AssetMeta[] = []
  function rewrite(text: string) {
    const mapped = text.replace(
      /(https?:\/\/[^/\s"'()<>]+)?\/a\/([\w-]+\.[a-z0-9]+)(?:\?td_asset=[\w-]+\.[\w-]+)?/gi,
      (path: string, origin: string | undefined, file: string) => {
        if (origin) {
          if (!URL.canParse(origin) || new URL(origin).origin !== appOrigin) return path
          if (origin.includes('@')) throw new TemplateError(400, 'Remove credentials from asset links.')
        }
        if (!queue.has(file)) queue.set(file, nanoid(pinned ? 10 : 24))
        return (pinned ? env.BETTER_AUTH_URL : '') + '/a/' + queue.get(file) + file.slice(file.lastIndexOf('.'))
      },
    )
    return pinned ? mapped : checkContent(mapped)
  }
  async function discard() {
    await Promise.allSettled(files.map((file) => deleteObject(key(file))))
  }
  try {
    rewriteStrings(design, rewrite)
    for (const [file, id] of queue) {
      const previous = 'canvasId' in from ? await sourceFile(file, from.canvasId, userId) : pinned?.get(file)
      if (!previous) throw new TemplateError(400, 'A referenced asset does not belong to this design.')
      let bytes = await getObject(file)
      if (!bytes) throw new TemplateError(409, 'A required template asset is unavailable.')
      if (previous.mime === 'text/css' || previous.mime === 'image/svg+xml')
        bytes = Buffer.from(rewrite(bytes.toString('utf8')))
      const copy = { id, mime: previous.mime, ext: previous.ext, size: bytes.length }
      await putObject(key(copy), bytes, copy.mime)
      files.push(copy)
    }
    return { files, discard }
  } catch (error) {
    await discard()
    throw error
  }
}
