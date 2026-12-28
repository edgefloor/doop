import { and, eq, inArray } from 'drizzle-orm'
import { canvasPages } from '../../shared/pages.ts'
import { scopeFromTargets, scopeTargets } from '../../shared/cardScope.ts'
import { elementIdSelector, newElementId } from '../../shared/elementId.ts'
import type { OrbitContext, OrbitReference } from '../../shared/orbitContext.ts'
import type { CardTarget } from '../../shared/types.ts'
import { FrameVersionConflict, runCanvasWrite } from '../canvasWrites.ts'
import { db } from '../db/index.ts'
import { frameVersions } from '../db/schema.ts'
import { frameHoldsElement } from '../frameElement.ts'
import { store } from '../store.ts'
import { readOrbitInstructions } from './instructions.ts'

export const staleContext = {
  error: 'A selected target or reference is no longer available. Review the selection and try again.',
}

/** Resolve only the requested references, while the caller holds this canvas. The text
 * is for this run alone. Only the canonical ids go onto a task or back to the browser. */
async function referencePrompt(canvasId: string, userId: string, references: OrbitReference[]) {
  if (!references.length) return ''
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  const versions = references.flatMap((ref) => (ref.kind === 'version' ? [ref.versionId] : []))
  const rows = versions.length
    ? await db
        .select({ id: frameVersions.id, frameId: frameVersions.frameId })
        .from(frameVersions)
        .where(and(eq(frameVersions.canvasId, canvasId), inArray(frameVersions.id, versions)))
    : []
  const instructions = references.some((ref) => ref.kind === 'project' || ref.kind === 'organization')
    ? await readOrbitInstructions(canvasId, userId)
    : undefined
  const lines = ['References for this card only. Leave reference frames unchanged unless explicitly targeted.']
  for (const ref of references) {
    switch (ref.kind) {
      case 'project':
      case 'organization': {
        const text = instructions?.[ref.kind]?.text
        if (!text) return
        lines.push(`Shared ${ref.kind} design instructions: ${JSON.stringify(text)}`)
        break
      }
      case 'brand':
        if (!canvas.tokens?.length && !canvas.guidelines?.length) return
        lines.push(
          'Use this canvas’s brand. Read get_tokens and list_guidelines, then get_guidelines for the relevant guides.',
        )
        break
      case 'guideline':
        if (!canvas.guidelines?.some((guide) => guide.name === ref.name)) return
        lines.push(`Read get_guidelines with name=${ref.name}.`)
        break
      case 'frame':
      case 'image':
      case 'version': {
        const frame = store.getFrame(ref.frameId)
        if (!frame || frame.canvasId !== canvasId || frame.demo) return
        if (ref.kind === 'version') {
          if (!rows.some((row) => row.id === ref.versionId && row.frameId === frame.id)) return
          lines.push(
            `Read get_frame_version with frame_id=${frame.id}, version_id=${ref.versionId}. Do not restore it unless asked.`,
          )
        } else {
          if (ref.kind === 'image' && !/<img\b/i.test(frame.html)) return
          lines.push(`Inspect reference ${ref.kind} ${frame.id} with screenshot_frame before designing.`)
        }
        break
      }
    }
  }
  return '\n  ' + lines.join('\n  ')
}

/** Stamping is reserved for an explicit handoff or submission. A retry or a resident
 * run can only verify an existing id, never retarget a stale positional selector. */
export async function resolveOrbitContext(canvasId: string, userId: string, context: OrbitContext, stampBy?: string) {
  const { viewingPageId } = context
  if (viewingPageId) {
    const canvas = store.getCanvas(canvasId)
    if (!canvas || !canvasPages(canvas).some((page) => page.id === viewingPageId)) return
  }
  const references = await referencePrompt(canvasId, userId, context.references ?? [])
  if (references === undefined) return
  const prompt = viewingPageId
    ? `\n  Page in view when requested: page_id="${viewingPageId}" (context only, no selection).${references}`
    : references
  if (!context.scope) return { context, prompt }

  const targets = scopeTargets(context.scope)
  const versions = new Map<string, number>()
  for (const target of targets) {
    const frame = store.getFrame(target.frameId)
    if (!frame || frame.canvasId !== canvasId || frame.demo) return
    if (target.elementId) {
      if (!(await frameHoldsElement(frame, target.elementId, stampBy === undefined ? 'agent' : 'editor'))) return
    } else if (target.selector) {
      if (stampBy === undefined || (target.frameUpdatedAt !== undefined && frame.updatedAt !== target.frameUpdatedAt))
        return
      versions.set(frame.id, frame.updatedAt)
    }
  }
  const resolved: CardTarget[] = []
  for (const { frameId, selector, elementId } of targets) {
    if (!selector || elementId) {
      resolved.push(elementId ? { frameId, elementId, selector: elementIdSelector(elementId) } : { frameId })
      continue
    }
    if (stampBy === undefined) return
    try {
      const result = await runCanvasWrite(canvasId, {
        type: 'stamp-element-id',
        frameId,
        selector,
        by: stampBy,
        elementId: newElementId(),
        ifUpdatedAt: versions.get(frameId),
      })
      if (!result) return
      // Multiple selections in one frame refer to the revision before our own annotations.
      versions.set(frameId, result.frame.updatedAt)
      resolved.push({ frameId, elementId: result.id, selector: elementIdSelector(result.id) })
    } catch (error) {
      if (error instanceof FrameVersionConflict) return
      throw error
    }
  }
  return { context: { ...context, scope: scopeFromTargets(resolved) }, prompt }
}
