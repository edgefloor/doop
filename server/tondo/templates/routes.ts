import type express from 'express'
import { ZodError } from 'zod'
import { resourceChoices } from '../../../shared/tondoResources.ts'
import { reportError } from '../../errorReports.ts'
import { loadCanvasContent } from '../../middleware/canvasLoading.ts'
import { store } from '../../store.ts'
import type { ResourceCatalog } from '../catalog.ts'
import { permissions, requireSource, sessionMember, TemplateError } from './access.ts'
import { list, preview, publish, templateCatalog } from './catalog.ts'
import { sourceChoices } from './snapshot.ts'
import { previewParams, publication } from './validation.ts'

export function mountTemplateRoutes(app: express.Express, catalog: ResourceCatalog) {
  const templates = templateCatalog(catalog)
  catalog.templates = templates
  const root = '/api/tondo/templates'
  app.use(root, (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  app.get(root, async (req, res) => res.json(await list(sessionMember(req))))
  app.get(resourceChoices.templates, async (req, res) => {
    res.json({ items: await templates.versions(sessionMember(req)) })
  })
  app.get('/api/tondo/templates/source/:id', loadCanvasContent, async (req, res) => {
    const member = sessionMember(req)
    await permissions(member)
    await requireSource(member, req.params.id)
    const source = store.getCanvas(req.params.id)
    if (!source) throw new TemplateError(404, 'Canvas unavailable.')
    res.json(sourceChoices(source))
  })
  app.get(root + '/:id/:version/preview', async (req, res) => {
    res.json(await preview(sessionMember(req), previewParams.parse(req.params)))
  })
  app.post(root, async (req, res) => {
    res.json(await publish(catalog, sessionMember(req), await publication.parseAsync(req.body)))
  })
  app.post(root + '/instantiate', async (req, res) => {
    res.json(await templates.instantiate(sessionMember(req), req.body))
  })
  const errors: express.ErrorRequestHandler = (error, req, res, _next) => {
    if (error instanceof TemplateError) return res.status(error.status).json({ error: error.message })
    if (error instanceof ZodError) return res.status(400).json({ error: 'Invalid template request.' })
    reportError(error, { where: 'templates', req })
    res.status(500).json({ error: 'Unable to complete this template request.' })
  }
  app.use(root, errors)
}
