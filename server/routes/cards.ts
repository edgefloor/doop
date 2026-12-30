import { parseOrbitContext } from '../../shared/orbitContext.ts'
import { resolveOrbitContext, staleContext } from '../orbit/context.ts'
import { NotSaved } from '../notSaved.ts'
import { reportError } from '../errorReports.ts'
import type express from 'express'
import * as actions from '../actions.ts'
import * as persist from '../db/persist.ts'
import * as allowance from '../allowance.ts'
import { MAX_CARD_CHARS, exceedsCardTargetLimit, MAX_CARD_TARGETS } from '../../shared/cardScope.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'
import { loadCanvas } from '../middleware/canvasLoading.ts'

/** A new press gets a new id. Keep just the card ids for recent HTTP replays, including
 *  replays arriving after the work has already failed or finished. */
const recentSends = new Map<string, string>()
const MAX_RECENT_SENDS = 10_000
const pendingSends = new Map<string, ReturnType<typeof runSubmission>>()

async function submit(req: express.Request, res: express.Response, canvasId: string, input: actions.CardSubmission) {
  const { id, name } = req.user!
  const requestId = req.body?.requestId
  const key =
    typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 100
      ? JSON.stringify([canvasId, id, 'retry' in input ? input.retry : null, requestId])
      : undefined
  const replay = key && recentSends.get(key)
  if (replay) {
    const card = await actions.task(canvasId, replay)
    if (!card) return res.status(409).json({ error: 'This submission was already processed' })
    return res.json({ ...card, submission: 'existing' })
  }
  /* Join before either the task load or the allowance check can yield. A card
     can already be finished by the time a second allowance check returns. */
  const pending = key ? pendingSends.get(key) : undefined
  const submission = pending ?? runSubmission(canvasId, name, id, input)
  if (key && !pending) pendingSends.set(key, submission)
  try {
    const result = await submission
    if (!result)
      return res
        .status(404)
        .json({ error: 'retry' in input ? 'card not found' : 'Canvas or selected targets no longer available' })
    if ('error' in result) return res.status(result === staleContext ? 409 : 403).json(result)
    if (key && !pending) {
      recentSends.set(key, result.card.id)
      if (recentSends.size > MAX_RECENT_SENDS) recentSends.delete(recentSends.keys().next().value!)
    }
    return res.json({ ...result.card, submission: result.action })
  } finally {
    if (key && !pending) pendingSends.delete(key)
  }
}

/** A refused write didn't buy any work. Preserve the original 503 even if
 *  the database is also unavailable for the compensating refund. */
async function metered<T>(gate: allowance.Allowance & { ok: boolean }, userId: string, write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (error) {
    if (error instanceof NotSaved)
      await allowance
        .refundResidentTask(gate, userId)
        .catch((cause: unknown) => reportError(cause, { where: 'cards.refund' }))
    throw error
  }
}

async function runSubmission(canvasId: string, name: string, id: string, input: actions.CardSubmission) {
  if ('context' in input && input.context) {
    const resolved = await resolveOrbitContext(canvasId, id, input.context, name)
    if (!resolved) return staleContext
    input = { ...input, context: resolved.context }
  }
  let plan = await actions.planSubmission(canvasId, name, input)
  if (!plan || plan.action === 'existing') return plan
  if ('retry' in input && plan.card.context && !(await resolveOrbitContext(canvasId, id, plan.card.context)))
    return staleContext
  const gate = await allowance.consumeResidentTask(id)
  if (!gate.ok) {
    /* The other send may have spent the last task starting this very card. */
    plan = await actions.planSubmission(canvasId, name, input)
    return plan?.action === 'existing' ? plan : { error: 'resident_limit', used: gate.used, limit: gate.limit }
  }
  plan = await metered(gate, id, actions.startSubmission(canvasId, name, input, plan, id))
  if (!plan || plan.action === 'existing') await allowance.refundResidentTask(gate, id)
  return plan
}

export function mountCardRoutes(app: express.Express): void {
  app.post('/api/canvases/:id/cards', loadCanvas, async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const title = String(req.body?.title ?? '').trim()
    if (!title) return res.status(400).json({ error: 'empty title' })
    if (exceedsCardTargetLimit(req.body?.scope)) {
      return res.status(400).json({ error: `Select up to ${MAX_CARD_TARGETS} targets per prompt` })
    }
    const context = parseOrbitContext(req.body?.context === undefined ? {} : req.body.context)
    if (!context) return res.status(400).json({ error: 'Invalid Orbit context.' })
    if (req.body?.scope !== undefined) {
      const legacy = parseOrbitContext({ scope: req.body.scope })
      if (!legacy?.scope || (context.scope && JSON.stringify(context.scope) !== JSON.stringify(legacy.scope)))
        return res.status(400).json({ error: 'Invalid or conflicting targets.' })
      context.scope = legacy.scope
      delete context.viewingPageId
    }
    return submit(req, res, req.params.id, {
      title,
      agents: req.body?.agents,
      attachments: req.body?.attachments,
      userId: req.user!.id,
      context: context.viewingPageId || context.scope || context.references?.length ? context : undefined,
      runner: req.body?.runner,
    })
  })

  app.post('/api/canvases/:canvasId/cards/:id/done', loadCanvas, async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    const card = await actions.completeCard(req.params.canvasId, req.params.id)
    if (!card) return res.status(404).json({ error: 'card not found' })
    res.json(card)
  })

  app.post('/api/canvases/:canvasId/cards/:id/retry', loadCanvas, async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    return submit(req, res, req.params.canvasId, { retry: req.params.id })
  })

  app.post('/api/canvases/:canvasId/cards/:id/stop', loadCanvas, async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    const card = await actions.stopCard(req.params.canvasId, req.params.id, req.user!.name)
    if (!card) return res.status(404).json({ error: 'card not found' })
    res.json(card)
  })

  app.post('/api/canvases/:canvasId/orbit/:id/steer', loadCanvas, async (req, res) => {
    const { canvasId, id: attempt } = req.params
    if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
    const id = req.body?.requestId
    if (!text || text.length > MAX_CARD_CHARS || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
      return res.status(400).json({ error: 'Invalid direction' })
    const { steerRun } = await import('../resident/liveRun.ts')
    if (!(await steerRun(canvasId, attempt, req.user!.id, { id, text })))
      return res.status(409).json({ error: 'This attempt cannot accept a direction.' })
    res.json({ ok: true, id })
  })

  app.post('/api/tasks/:id/feedback', async (req, res) => {
    const canvasId = await persist.taskCanvasId(req.params.id)
    if (!canvasId) return res.status(404).json({ error: 'task not found' })
    if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
    /* only a task the canvas still shows takes a reply: checked before the reply is charged */
    if (!(await actions.task(canvasId, req.params.id))) return res.status(404).json({ error: 'task not found' })
    const text = String(req.body?.text ?? '').trim()
    if (!text) return res.status(400).json({ error: 'empty text' })
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    const fb = await metered(
      gate,
      req.user!.id,
      actions.addTaskFeedback(canvasId, req.params.id, req.user!.name, text, req.user!.id),
    )
    if (!fb) {
      await allowance.refundResidentTask(gate, req.user!.id)
      return res.status(404).json({ error: 'task not found or empty text' })
    }
    res.json(fb)
  })

  app.post('/api/feedback/:id/retry', async (req, res) => {
    const canvasId = await persist.feedbackCanvasId(req.params.id)
    if (!canvasId) return res.status(404).json({ error: 'feedback not found' })
    if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
    if (!(await actions.feedback(canvasId)).some((feedback) => feedback.id === req.params.id))
      return res.status(404).json({ error: 'feedback not found' })
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    res.json(
      await metered(
        gate,
        req.user!.id,
        actions.retryTaskFeedback(canvasId, req.params.id, req.user!.name, req.user!.id),
      ),
    )
  })
}
