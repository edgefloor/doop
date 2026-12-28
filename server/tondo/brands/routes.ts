import express from 'express'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { isTokenName } from '../../../shared/designTokens.ts'
import { MAX_CANVAS_NAME } from '../../../shared/pages.ts'
import { libraryFamilies } from '../../../shared/fonts.ts'
import { resourceChoices } from '../../../shared/tondoResources.ts'
import { canvasesFor } from '../../access.ts'
import { newCanvasHome } from '../../canvasPlacement.ts'
import { libraryBlock, publishedOn, serves } from '../../componentLibrary.ts'
import { db } from '../../db/index.ts'
import { canvases } from '../../db/schema.ts'
import { listFonts } from '../../fonts.ts'
import { undoRequestWrites } from '../../middleware/errors.ts'
import { takeImportSlot } from '../../routes/imports.ts'
import { store } from '../../store.ts'
import { websiteAccessErrorMessage } from '../../websiteAccess.ts'
import type { CatalogMember, ResourceCatalog } from '../catalog.ts'
import { BrandError, StaleBrandReview } from './errors.ts'
import { brandImage, images, readUpload, uploadImage, sendImage } from './media.ts'
import { brandMember, brandPermissions } from './member.ts'
import { brandService } from './service.ts'
import { websiteProposal } from './website.ts'

const id = z.string().regex(/^[\w-]{1,128}$/)
const kit = z.object({ id, version: z.int().positive().max(2147483647) })
const application = z.object({ kit, mode: z.enum(['copy', 'linked']) })
const target = z.object({ canvasId: id })
const decisions = z.record(z.string().refine(isTokenName), z.enum(['keep', 'replace']))
const review = target.extend({ application, decisions: decisions.optional() })
const apply = review.extend({ reviewToken: z.string().min(1).max(1024) })
const create = z.object({ name: z.string().trim().min(1).max(MAX_CANVAS_NAME), application })
const website = z.object({ url: z.string().trim().min(1).max(4096), authorized: z.literal(true) })

function member(req: express.Request) {
  return brandMember(req.user?.id, id.optional().parse(req.query.workspaceId))
}

async function sources({ userId, workspaceId }: CatalogMember) {
  return (await canvasesFor(userId)).filter((c) => (c.workspaceId ?? null) === workspaceId)
}

async function library(who: CatalogMember) {
  const workspaceId = who.workspaceId ?? undefined
  const fonts = libraryFamilies(listFonts(workspaceId ? { workspaceId } : { personal: true }, who.userId))
  const components: { name: string; html: string; library: string }[] = []
  if (libraryBlock({ workspaceId })) return { fonts, components }
  // A workspace-wide kit cannot include a private folder's library.
  for (const source of await sources(who)) {
    if (!serves(source, { workspaceId, id: '' })) continue
    for (const item of publishedOn(source.id)) {
      const html = (item.rawCss ? '<style>' + item.rawCss + '</style>\n' : '') + item.template
      if (html.length <= 24000) components.push({ name: item.name, html, library: source.name })
      if (components.length === 100) return { fonts, components }
    }
  }
  return { fonts, components }
}

export function mountBrandRoutes(app: express.Express, catalog: ResourceCatalog) {
  catalog.brands = brandService
  const router = express.Router()
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/versions', async (req, res) => {
    res.json({ items: await brandService.versions(member(req)) })
  })
  router.get('/:id/:version/assets/:asset', async (req, res) => {
    const version = kit.parse({ id: req.params.id, version: Number(req.params.version) })
    const file = await brandImage(member(req), version, id.parse(req.params.asset))
    sendImage(res, file)
  })
  router.post('/uploads', express.raw({ type: 'application/octet-stream', limit: '50mb' }), async (req, res) => {
    res.json(await uploadImage(member(req), req.user!.name, req.get('X-File-Name'), req.body))
  })
  router.get('/uploads/:id', async (req, res) => {
    sendImage(res, await readUpload(member(req), id.parse(req.params.id)))
  })
  router.get('/permissions', async (req, res) => {
    res.json(await brandPermissions(member(req)))
  })
  router.get('/canvases', async (req, res) => {
    res.json((await sources(member(req))).map(({ id, name }) => ({ id, name })))
  })
  router.get('/assets', async (req, res) => {
    const who = member(req)
    res.json(await images(who, await sources(who)))
  })
  router.get('/library', async (req, res) => {
    res.json(await library(member(req)))
  })
  router.post('/read', async (req, res) => {
    res.json(await brandService.read(member(req), kit.parse(req.body.kit)))
  })
  router.post('/save', async (req, res) => {
    res.json(await brandService.save(member(req), req.body))
  })
  router.post('/extract', async (req, res) => {
    res.json(await brandService.extract(member(req), target.parse(req.body).canvasId))
  })
  router.post('/website', async (req, res) => {
    const who = member(req)
    const { url } = website.parse(req.body)
    if (!takeImportSlot(who.userId)) throw new BrandError(429, 'Too many imports. Try again in a minute.')
    const { importPage, assertPublicHttpUrl } = await import('../../importer.ts')
    try {
      assertPublicHttpUrl(url)
      res.json(websiteProposal((await importPage(url)).html))
    } catch (e) {
      if (e instanceof BrandError) throw e
      throw new BrandError(
        422,
        websiteAccessErrorMessage(e, 'user') ?? 'Could not import this page. Use a public HTTP or HTTPS address.',
      )
    }
  })
  router.post('/link', async (req, res) => {
    res.json(await brandService.link(member(req), target.parse(req.body).canvasId))
  })
  router.post('/review', async (req, res) => {
    const input = review.parse(req.body)
    res.json(await brandService.review(member(req), input.canvasId, input.application, input.decisions))
  })
  router.post('/apply', async (req, res) => {
    const input = apply.parse(req.body)
    await brandService.applyReviewed(member(req), input.canvasId, input.application, input.reviewToken, input.decisions)
    res.json({ ok: true })
  })
  router.post('/create', async (req, res) => {
    const who = member(req)
    const input = create.parse(req.body)
    const place = newCanvasHome(who.userId, who.workspaceId ?? undefined)
    if ('status' in place) throw new BrandError(place.status, place.message ?? place.error)
    const destination = { ...who, workspaceId: place.workspaceId ?? null }
    await brandService.read(destination, input.application.kit)
    const canvas = await store.createStoredCanvas(input.name, who.userId, place.workspaceId)
    try {
      await brandService.apply(destination, canvas.id, input.application)
    } catch (error) {
      // createStoredCanvas inserts the access row immediately, outside the journal.
      undoRequestWrites(res)
      await db.delete(canvases).where(and(eq(canvases.id, canvas.id), eq(canvases.ownerId, who.userId)))
      throw error
    }
    res.json({ canvasId: canvas.id })
  })
  const refusal: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent || !(error instanceof BrandError || error instanceof z.ZodError)) return next(error)
    undoRequestWrites(res)
    if (error instanceof BrandError)
      return res
        .status(error.status)
        .json({ error: error.message, code: error instanceof StaleBrandReview ? 'stale_review' : undefined })
    res.status(400).json({ error: 'Invalid brand kit request.' })
  }
  router.use(refusal)
  app.use(resourceChoices.brands.slice(0, -'/versions'.length), router)
}
