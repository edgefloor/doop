import type { Express } from 'express'
import { learnApi, type LearnCatalog, type LearnDashboard } from '../../../shared/learn.ts'
import type { ResourceCatalog } from '../catalog.ts'
import { reader, refuse } from './access.ts'
import { exercise, latest, start, update } from './attempts.ts'
import { saveInput, startInput } from './input.ts'
import { entries, published, save, visible } from './lessons.ts'

/** Mounted after both requireSession and mountTondoSession. */
export function mountLearnRoutes(app: Express, catalog: ResourceCatalog) {
  app.use(learnApi.catalog, (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  app.get(learnApi.status, async (req, res) => {
    res.json({ visible: await visible(await reader(req)) })
  })
  app.get(learnApi.catalog, async (req, res) => {
    const viewer = await reader(req)
    const [lessons, attempts] = await Promise.all([published(viewer), latest(viewer)])
    res.json({ lessons, attempts, scopes: viewer.scopes } satisfies LearnCatalog)
  })
  app.get(learnApi.instructor, async (req, res) => {
    const viewer = await reader(req)
    res.json({
      entries: await entries(viewer),
      scopes: viewer.scopes,
      workspaces: viewer.teaching,
      providers: { templates: !!catalog.templates, brands: !!catalog.brands },
    } satisfies LearnDashboard)
  })
  app.post(learnApi.instructor, async (req, res) => {
    const viewer = await reader(req)
    if (!viewer.scopes.length) refuse(403, 'Instructor access required.')
    res.json(await save(viewer, catalog, saveInput(req.body)))
  })
  app.post(`${learnApi.catalog}/start/:slug`, async (req, res) => {
    res.json(await start(await reader(req), catalog, req.params.slug, startInput(req.body)))
  })
  app.get(`${learnApi.catalog}/canvas/:id`, async (req, res) => {
    res.json(await exercise(await reader(req), req.params.id))
  })
  app.patch(`${learnApi.catalog}/canvas/:id`, async (req, res) => {
    res.json(await update(await reader(req), req.params.id, req.body))
  })
}
