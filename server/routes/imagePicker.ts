import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type express from 'express'
import { z } from 'zod'
import type { ImagePage, ImageScope } from '../../shared/imagePicker.ts'
import { CanvasFileError } from '../canvasFileError.ts'
import { copyImageToCanvas, listFiles, previewImage } from '../canvasFiles.ts'
import { env } from '../env.ts'
import { reportError } from '../errorReports.ts'
import { INTERNAL_ERROR } from '../http.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'
import { undoRequestWrites } from '../middleware/errors.ts'

const scope = z.enum(['canvas', 'account', 'workspace'])
const selection = z.object({ scope })
const search = selection.extend({
  query: z
    .string()
    .max(160)
    .trim()
    .refine((value) => !value.includes('\0'))
    .optional(),
  offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().max(10_000_000)).optional(),
})

function picker(req: express.Request<{ id: string }>, scope: ImageScope) {
  return { canvasId: req.params.id, userId: req.user!.id, scope, picker: true } as const
}

// On self-hosted servers an asset id alone can unlock the original. Encrypt it
// for this requester, destination and scope. The handle never confers access.
function handleKey({ userId, canvasId, scope }: ReturnType<typeof picker>) {
  return createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(JSON.stringify(['tondo:image-picker:v1', userId, canvasId, scope]))
    .digest()
}

function imageHandle(key: Buffer, id: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, cipher.update(id, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}

function imageId(key: Buffer, handle: string) {
  const missing = new CanvasFileError(404, 'Image unavailable.')
  if (handle.length > 256) throw missing
  const body = Buffer.from(handle, 'base64url')
  if (body.length <= 28 || body.toString('base64url') !== handle) throw missing
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, body.subarray(0, 12))
    decipher.setAuthTag(body.subarray(-16))
    return Buffer.concat([decipher.update(body.subarray(12, -16)), decipher.final()]).toString('utf8')
  } catch {
    throw missing
  }
}

/** Mounted behind the session and hosted organization gates. */
export function mountImagePicker(app: express.Express) {
  const base = '/api/canvases/:id/images'
  app.use(base, async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    if (!req.user) return res.status(401).json({ error: 'Sign in to browse images.' })
    if (await requireCanvas(req, res, req.params.id, 'edit')) next()
  })
  app.get(base, async (req, res) => {
    const { scope, query, offset } = search.parse(req.query)
    const access = picker(req, scope)
    const key = handleKey(access)
    const { files, next_offset } = await listFiles({ ...access, query: query || undefined, kind: 'image' }, offset)
    res.json({
      files: files.map(({ id, ...image }) => ({ ...image, handle: imageHandle(key, id) })),
      next_offset,
    } satisfies ImagePage)
  })
  app.get(`${base}/:handle/preview`, async (req, res) => {
    const access = picker(req, selection.parse(req.query).scope)
    const preview = await previewImage(access, imageId(handleKey(access), req.params.handle))
    res.type('image/webp').send(preview)
  })
  app.post(`${base}/:handle/use`, async (req, res) => {
    const access = picker(req, selection.parse(req.body).scope)
    const { url } = await copyImageToCanvas(access, imageId(handleKey(access), req.params.handle), req.user!.name)
    res.json({ url })
  })
  const refusal: express.ErrorRequestHandler = (error, req, res, next) => {
    if (res.headersSent) return next(error)
    undoRequestWrites(res)
    if (error instanceof CanvasFileError) return res.status(error.status).json({ error: error.message })
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid image request.' })
    reportError(error, { where: 'images.picker', req })
    res.status(500).json({ error: INTERNAL_ERROR })
  }
  app.use(base, refusal)
}
