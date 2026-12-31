import { savedAttempts } from './diagnosticStore.ts'
import { recentAttempts } from './diagnostics.ts'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type express from 'express'
import type { Environment, ExecutionOverview, WorkerStatus } from '../../shared/orbitExecution.ts'
import { env } from '../env.ts'
import { instructionAccess, isAdmin } from '../access.ts'
import { workerCall, workerRequest, type Worker } from './workers.ts'

async function canRead(owner: string, environment: Environment) {
  if (owner !== environment.user) return false
  const access = await instructionAccess(owner, environment.canvas)
  return access?.editProject && (access.workspaceId ?? '') === environment.team
}

async function view(w: Worker, owner?: string) {
  const status = await workerCall<WorkerStatus>(w, 'status', { owner }, AbortSignal.timeout(6000))
  if (owner) {
    const visible = await Promise.all(status.environments.map((e) => canRead(owner, e)))
    status.environments = status.environments.filter((_, i) => visible[i])
    const ids = new Set(status.environments.map((e) => e.id))
    status.history = status.history.filter((entry) => entry.environment && ids.has(entry.environment))
  } else status.assignedUsers = w.users
  return status
}

// Session middleware runs first. An administrator may revoke leases and
// see usage, but only the original author with current edit access gets files.
export function mountEnvironments(app: express.Express) {
  app.get('/api/orbit/diagnostics', async (req, res) => {
    if (!isAdmin(req.user)) return res.sendStatus(403)
    res
      .set('Cache-Control', 'private, no-store')
      .attachment('orbit-diagnostics.json')
      .json({ attempts: await savedAttempts(recentAttempts()).catch(() => recentAttempts()) })
  })
  app.get('/api/orbit/environments', async (req, res) => {
    const admin = isAdmin(req.user)
    const owner = admin && req.query.all === '1' ? undefined : req.user!.id
    const assigned = env.TONDO_ORBIT_WORKERS.filter((w) => owner === undefined || w.users.includes(owner))
    const workers = await Promise.all(
      assigned.map(async (w) => ({ id: w.id, status: await view(w, owner).catch(() => null) })),
    )
    res
      .set('Cache-Control', 'private, no-store')
      .json({ admin: admin && env.TONDO_ORBIT_WORKERS.length > 0, workers } satisfies ExecutionOverview)
  })
  app.put('/api/orbit/environments/:worker/drain', async (req, res) => {
    const worker = env.TONDO_ORBIT_WORKERS.find((w) => w.id === req.params.worker)
    if (!isAdmin(req.user) || !worker) return res.sendStatus(403)
    if (typeof req.body?.draining !== 'boolean') return res.sendStatus(400)
    try {
      await workerCall(worker, 'drain', { draining: req.body.draining, actor: req.user!.id }, AbortSignal.timeout(6000))
      res.json({ ok: true })
    } catch {
      res.status(409).json({ error: 'Workspace worker unavailable' })
    }
  })
  const route = '/api/orbit/environments/:worker/:id'
  app.put('/api/orbit/environments/:worker/:id/quota', async (req, res) => {
    const worker = env.TONDO_ORBIT_WORKERS.find((w) => w.id === req.params.worker && w.users.includes(req.params.id))
    if (!isAdmin(req.user) || !worker) return res.sendStatus(403)
    try {
      await workerCall(
        worker,
        'quota',
        { id: req.params.id, quota: req.body?.quota, actor: req.user!.id },
        AbortSignal.timeout(6000),
      )
      res.json({ ok: true })
    } catch {
      res.status(409).json({ error: 'Workspace limits unavailable' })
    }
  })
  app.post(route, async (req, res) => {
    const { action, all } = req.body ?? {}
    const owner = isAdmin(req.user) && all === true ? undefined : req.user!.id
    const w = env.TONDO_ORBIT_WORKERS.find(
      (x) => x.id === req.params.worker && (owner === undefined || x.users.includes(owner)),
    )
    if (
      !w ||
      (action === 'allow' || action === 'block'
        ? !w.users.includes(req.params.id)
        : !/^[a-f0-9]{64}$/.test(req.params.id)) ||
      !['stop', 'delete', 'block', 'allow'].includes(action) ||
      (owner !== undefined && action !== 'stop' && action !== 'delete')
    )
      return res.sendStatus(403)
    try {
      await workerCall(
        w,
        'manage',
        { id: req.params.id, owner, action, actor: req.user!.id },
        AbortSignal.timeout(20000),
      )
      console.info('[orbit] workspace management', {
        actor: req.user!.id,
        worker: w.id,
        environment: req.params.id,
        action,
      })
      res.json({ ok: true })
    } catch {
      res.status(409).json({ error: 'Workspace action unavailable' })
    }
  })
  app.get(route + '/download', async (req, res) => {
    const owner = req.user!.id
    const w = env.TONDO_ORBIT_WORKERS.find((x) => x.id === req.params.worker && x.users.includes(owner))
    if (!w) return res.sendStatus(403)
    const id = req.params.id ?? ''
    const status = await view(w, owner)
    if (!status.environments.some((e) => e.id === id && !e.blocked && e.bytes > 0)) return res.sendStatus(403)
    const file = await workerRequest(w, 'download', { owner, id })
    if (!file.ok || !file.body) return res.sendStatus(409)
    res.set('Cache-Control', 'private, no-store').attachment('orbit-' + id.slice(0, 12) + '.tar')
    await pipeline(Readable.from(file.body), res)
  })
}
