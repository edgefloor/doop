import { assetTicket } from './assets.ts'
import express from 'express'
import { and, eq, gt } from 'drizzle-orm'
import { env } from '../env.ts'
import { db } from '../db/index.ts'
import { whopAccess, whopInvitations, whopShared, workspaces, canvases } from '../db/schema.ts'
import { canAccessCanvas, canEditCanvas } from '../access.ts'
import { rateLimiter } from '../rateLimit.ts'
import { hostedConfig } from './config.ts'
import { eventSubject } from './whop.ts'
import {
  changeSeat,
  invalidate,
  membership,
  MembershipError,
  WhopLinkRequired,
  refresh,
  roster,
  scope,
  syncMembership,
} from './membership.ts'

const manual = rateLimiter({ limit: 5, windowMs: 60_000 })
export function mountTondoPublic(app: express.Express) {
  const cfg = hostedConfig()
  app.get('/api/tondo', (_req, res) => {
    res.set('Cache-Control', 'private, no-store')
    if (!cfg) return res.json({ hosted: false })
    res.json({ hosted: true, ...cfg.links, mcp: env.BETTER_AUTH_URL + '/mcp' })
  })
  if (!cfg) return
  app.get('/source', (_req, res) => res.redirect(cfg.links.source))
  app.use(
    [
      '/cli',
      '/claude-extension',
      '/api/account-exists',
      '/api/admin',
      '/api/community',
      '/api/billing',
      '/api/desktop',
      '/api/local-agent',
      '/api/live-activities',
      '/api/editor',
      '/api/cli',
      '/relay',
      '/ingest',
      '/gemini-cloud',
      '/local-agent',
    ],
    (_req, res) => res.sendStatus(404),
  )
  app.post('/webhooks/whop', express.raw({ type: 'application/json', limit: '512kb' }), async (req, res) => {
    let subject: string | null
    const id = req.get('webhook-id')
    if (!id || !Buffer.isBuffer(req.body)) return res.sendStatus(400)
    try {
      subject = eventSubject(req.body, {
        'webhook-id': id,
        'webhook-signature': req.get('webhook-signature') ?? '',
        'webhook-timestamp': req.get('webhook-timestamp') ?? '',
      })
    } catch {
      return res.sendStatus(401)
    }
    if (!subject) return res.sendStatus(204)
    const userId = await invalidate(id, subject)
    res.sendStatus(204)
    // The expired row is the durable retry marker. Every new request checks it.
    if (userId) {
      const { recheckOpenAccess } = await import('../realtime/access.ts')
      await Promise.allSettled([recheckOpenAccess(), refresh(userId)])
    }
  })
}

export function mountTondoSession(app: express.Express) {
  if (!env.TONDO_HOSTED) return
  app.use('/api', (req, res, next) => {
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.headers.origin &&
      req.headers.origin !== env.BETTER_AUTH_URL
    )
      return res.sendStatus(403)
    next()
  })
  app.all('/api/tondo/membership', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    const userId = req.user!.id
    const post = req.method === 'POST'
    if (req.method !== 'GET' && !post) return res.sendStatus(405)
    if (post && (!req.is('application/json') || req.get('x-tondo') !== '1')) return res.sendStatus(403)
    const { op, target, workspaceId } = post ? (req.body ?? {}) : {}
    const force = op === 'refresh'
    if (force && !manual.take(userId))
      return res.status(429).json({ error: 'Please wait a minute before checking again.' })
    try {
      let state = await membership(userId, force)
      const [person] = await db.select().from(whopAccess).where(eq(whopAccess.userId, userId))
      if (!person) return res.status(503).json({ error: 'Whop is temporarily unavailable.' })
      if (post && !force) {
        if (typeof workspaceId !== 'string' || typeof target !== 'string') return res.sendStatus(400)
        if (op !== 'accept' && !state.orgs.some((o) => o.id === workspaceId)) return res.sendStatus(403)
        if (op === 'select') {
          await db.update(whopAccess).set({ selected: workspaceId }).where(eq(whopAccess.userId, userId))
        } else if (op === 'accept' || op === 'remove' || op === 'invite' || op === 'cancel') {
          await changeSeat(userId, workspaceId, op, target)
        } else if (op === 'share' || op === 'unshare') {
          const [canvas] = await db
            .select({ id: canvases.id })
            .from(canvases)
            .where(and(eq(canvases.id, target), eq(canvases.ownerId, userId), eq(canvases.workspaceId, workspaceId)))
          if (!canvas || !(await canEditCanvas(userId, canvas))) return res.sendStatus(403)
          if (op === 'share')
            await db.insert(whopShared).values({ canvasId: target, workspaceId }).onConflictDoNothing()
          else await db.delete(whopShared).where(eq(whopShared.canvasId, target))
          await syncMembership()
        } else return res.sendStatus(400)
        state = await membership(userId)
      }
      const invitations = await db
        .select({ id: whopInvitations.id, workspaceId: workspaces.id, name: workspaces.name })
        .from(whopInvitations)
        .innerJoin(workspaces, eq(workspaces.id, whopInvitations.workspaceId))
        .where(and(eq(whopInvitations.subject, person.subject), gt(whopInvitations.expiresAt, Date.now())))
      const id = state.selected?.id
      const owner = state.selected?.role === 'owner'
      const projects = id
        ? await db
            .select({ id: canvases.id, name: canvases.name, shared: whopShared.canvasId })
            .from(canvases)
            .leftJoin(whopShared, eq(whopShared.canvasId, canvases.id))
            .where(and(eq(canvases.ownerId, userId), eq(canvases.workspaceId, id)))
        : []
      return res.json({
        ...state,
        invitations,
        subject: person.subject,
        projects,
        ...(owner && id ? await roster(db, id) : {}),
      })
    } catch (e) {
      if (!post && e instanceof WhopLinkRequired)
        return res.json({ needsWhop: true, orgs: [], invitations: [], projects: [], unavailable: false })
      if (e instanceof MembershipError) return res.status(403).json({ error: e.message })
      throw e
    }
  })
  app.use('/api', async (req, res, next) => {
    const userId = req.user!.id
    try {
      const { selected, unavailable } = await membership(userId)
      if (!selected)
        return res
          .status(unavailable ? 503 : 403)
          .json({ error: unavailable ? 'whop_unavailable' : 'membership_required' })
      if (req.impersonatedBy) return res.sendStatus(403)
      return scope.run({ userId, workspaceId: selected.id }, next)
    } catch (e) {
      if (e instanceof MembershipError) return res.status(403).json({ error: 'membership_required' })
      throw e
    }
  })
  app.post('/api/tondo/assets', async (req, res) => {
    const { canvasId, ids } = req.body ?? {}
    if (
      typeof canvasId !== 'string' ||
      !Array.isArray(ids) ||
      ids.length > 1000 ||
      !ids.every((id) => typeof id === 'string' && id.length <= 128)
    )
      return res.sendStatus(400)
    if (!(await canAccessCanvas(req.user!.id, { id: canvasId }))) return res.sendStatus(403)
    res
      .set('Cache-Control', 'private, no-store')
      .json(Object.fromEntries(ids.map((id) => [id, assetTicket(id, canvasId, req.user!.id)])))
  })
  app.use('/api/workspaces', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    if (/^\/[^/]+\/folders(?:\/|$)/.test(req.path)) return next()
    if (req.method === 'PATCH' && /^\/[^/]+$/.test(req.path) && Object.keys(req.body ?? {}).every((k) => k === 'name'))
      return next()
    return res.status(403).json({ error: 'Manage seats and billing through your Tondo organization.' })
  })
  app.use('/api/canvases/:id/actor', (_req, res) => res.sendStatus(403))
  app.use(['/api/canvases/:id/members', '/api/canvases/:id/claim', '/api/canvases/:id/sync-keys'], (req, res, next) =>
    req.method === 'GET' ? next() : res.sendStatus(403),
  )
}
