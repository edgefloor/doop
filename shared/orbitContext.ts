import { z } from 'zod'
import { MAX_CARD_TARGETS, parseCardScope } from './cardScope.ts'
import { isElementId } from './elementId.ts'
import type { CardScope } from './types.ts'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const target = z.strictObject({
  frameId: id,
  frameUpdatedAt: z.number().int().nonnegative().optional(),
  selector: z.string().trim().min(1).max(1000).optional(),
  elementId: z.string().refine(isElementId).optional(),
})

const reference = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['frame', 'image']), frameId: id }),
  z.strictObject({ kind: z.literal('version'), frameId: id, versionId: id }),
  z.strictObject({ kind: z.literal('guideline'), name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }),
  z.strictObject({ kind: z.literal('brand') }),
  z.strictObject({ kind: z.enum(['project', 'organization']) }),
])

export type OrbitReference = z.infer<typeof reference>
// Only safe pointers may appear in clipboard prose, including the default <canvas>:page1.
export const orbitPageId = z.string().regex(/^[A-Za-z0-9_:-]{1,100}$/)
export interface OrbitContext {
  /** Where an unselected request was made. Never an edit scope. */
  viewingPageId?: string
  scope?: CardScope
  references?: OrbitReference[]
}

interface Instructions {
  text: string
  canEdit: boolean
}

export interface OrbitInstructions {
  project: Instructions
  organization?: Instructions
}

export const MAX_ORBIT_REFERENCES = 32
const contextSchema = z.strictObject({
  viewingPageId: orbitPageId.optional(),
  scope: target
    .extend({
      additionalTargets: z
        .array(target)
        .max(MAX_CARD_TARGETS - 1)
        .optional(),
    })
    .optional(),
  references: z.array(reference).max(MAX_ORBIT_REFERENCES).optional(),
})

/** Validate the whole request. Losing an invalid target would broaden an edit. */
export function parseOrbitContext(value: unknown): OrbitContext | undefined {
  const result = contextSchema.safeParse(value)
  if (!result.success) return undefined
  const { viewingPageId, scope, references } = result.data
  return {
    ...(viewingPageId && !scope && { viewingPageId }),
    ...(scope && { scope: parseCardScope(scope) }),
    ...(references && { references: [...new Map(references.map((ref) => [JSON.stringify(ref), ref])).values()] }),
  }
}
