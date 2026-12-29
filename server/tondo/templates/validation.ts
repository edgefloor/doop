import { z } from 'zod'
import { MAX_CANVAS_NAME } from '../../../shared/pages.ts'
import type { TemplateInstance, TemplatePublish } from '../../../shared/tondoTemplates.ts'
import { sniffMime } from '../../assets.ts'
import { catalogText } from './snapshot.ts'

const id = z.string().regex(/^[\w.:-]{1,128}$/)
const version = z.strictObject({ id, version: z.int().positive().max(2147483647) })
export const previewParams = version.extend({
  version: z
    .string()
    .regex(/^[1-9]\d{0,9}$/)
    .transform(Number)
    .pipe(version.shape.version),
})
const ids = z
  .array(id)
  .nonempty()
  .refine((values) => new Set(values).size === values.length)
const selection = z.strictObject({ pageIds: ids, frameIds: ids })
const brand = z.strictObject({ kit: version, mode: z.enum(['linked', 'copy']) })
const name = z.string().trim().min(1).max(MAX_CANVAS_NAME)
const label = (max: number) => z.string().trim().max(max).transform(catalogText)
const cover = z
  .string()
  .max(200_000)
  .refine(async (value) => {
    if (value.length > 200_000) return false
    const match = /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
    if (!match) return false
    const bytes = Buffer.from(match[2]!, 'base64')
    if (bytes.toString('base64') !== match[2] || sniffMime(bytes) !== match[1]) return false
    try {
      const { default: sharp } = await import('sharp')
      await sharp(bytes, { limitInputPixels: 16_000_000 }).metadata()
      return true
    } catch {
      return false
    }
  })

export const publication: z.ZodType<TemplatePublish> = z.strictObject({
  canvasId: id,
  id: id.optional(),
  name: name.transform(catalogText),
  visibility: z.enum(['personal', 'organization', 'platform']),
  description: label(2000),
  category: label(100),
  tags: z.array(label(64)).max(30),
  cover: cover.nullable(),
  brand: brand.optional(),
  lesson: version.optional(),
  selection: selection.extend({ wholeCanvas: z.literal(true).optional() }).optional(),
})

export const instance: z.ZodType<TemplateInstance> = z.strictObject({
  template: version,
  selection: selection.optional(),
  name,
  requestId: id,
  brand: brand.optional(),
})
