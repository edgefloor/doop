import { mountEnvironments } from './environmentRoutes.ts'
import { scopeTargets } from '../../shared/cardScope.ts'
import type express from 'express'
import { z } from 'zod'
import { parseOrbitContext } from '../../shared/orbitContext.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'
import { loadCanvas } from '../middleware/canvasLoading.ts'
import { resolveOrbitContext, staleContext } from './context.ts'
import { readOrbitInstructions, writeOrbitInstructions } from './instructions.ts'

const instructionEdit = z.strictObject({
  scope: z.enum(['project', 'organization']),
  text: z
    .string()
    .max(8000)
    .refine((value) => !value.includes('\0')),
  confirmShared: z.literal(true),
  // Only a precondition. The destination is always determined from the canvas row.
  expectedWorkspaceId: z.string().min(1).max(128).nullable().optional(),
})

export function mountOrbitRoutes(app: express.Express) {
  mountEnvironments(app)
  app.get('/api/canvases/:id/orbit-instructions', async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    res.set('Cache-Control', 'no-store').json(await readOrbitInstructions(canvas.id, req.user!.id))
  })

  app.put('/api/canvases/:id/orbit-instructions', async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const input = instructionEdit.safeParse(req.body)
    if (!input.success)
      return res.status(400).json({ error: 'Confirm the shared change and supply up to 8000 characters.' })
    const { scope, text } = input.data
    const userId = req.user!.id
    if (!(await writeOrbitInstructions(canvas.id, userId, scope, text.trim(), input.data.expectedWorkspaceId)))
      return res.status(403).json({ error: 'You cannot edit these shared instructions.' })
    res.json(await readOrbitInstructions(canvas.id, userId))
  })

  // Prepare an explicit handoff without starting a task or disclosing the referenced content.
  app.post('/api/canvases/:id/orbit-context', loadCanvas, async (req, res) => {
    const context = parseOrbitContext(req.body?.context)
    if (!context) return res.status(400).json({ error: 'Invalid Orbit context.' })
    const stamp = context.scope && scopeTargets(context.scope).some((t) => t.selector && !t.elementId)
    const canvas = await requireCanvas(req, res, req.params.id, stamp ? 'comment' : 'view')
    if (!canvas) return
    const resolved = await resolveOrbitContext(canvas.id, req.user!.id, context, stamp ? req.user!.name : undefined)
    if (!resolved) return res.status(409).json(staleContext)
    res.json({ context: resolved.context })
  })
}
