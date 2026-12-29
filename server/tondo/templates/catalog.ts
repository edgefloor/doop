import { and, desc, eq, isNull } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { BrandApplication, ResourceVersion, ResourceVisibility } from '../../../shared/tondoResources.ts'
import type {
  TemplateInstance,
  TemplatePreview,
  TemplatePublish,
  TemplateSummary,
} from '../../../shared/tondoTemplates.ts'
import { canEditCanvas } from '../../access.ts'
import { placeCanvas } from '../../canvasBackend.ts'
import { db } from '../../db/index.ts'
import { deleteCanvas, deleteCanvasRow, saveCanvasCopy } from '../../db/persist.ts'
import { assets, canvases, templateCopies as copies, templateVersions as versions } from '../../db/schema.ts'
import { transaction } from '../../journal.ts'
import { store } from '../../store.ts'
import type { CatalogMember, ResourceCatalog, TemplateCatalog } from '../catalog.ts'
import { canCopy, permissions, privateHome, requireSource, TemplateError, visibleTo } from './access.ts'
import { copyFiles } from './files.ts'
import { rekey, selectDesign, snapshot, sourceChoices } from './snapshot.ts'
import { instance } from './validation.ts'

const choice = { id: versions.id, version: versions.version, name: versions.name, visibility: versions.visibility }

export async function list(member: CatalogMember) {
  const { scopes } = await permissions(member)
  const rows = await db
    .select({ ...choice, details: versions.details, publisher: versions.publisher })
    .from(versions)
    .where(visibleTo(member))
    .orderBy(versions.name, desc(versions.version))
  const items = rows.map(({ details, publisher, ...item }) => ({
    ...item,
    ...details,
    canPublish: publisher === member.userId && scopes.includes(item.visibility),
  }))
  return { items, scopes }
}

function visibleVersion(member: CatalogMember, template: ResourceVersion) {
  return and(visibleTo(member), eq(versions.id, template.id), eq(versions.version, template.version))
}

export async function preview(member: CatalogMember, template: ResourceVersion): Promise<TemplatePreview> {
  await permissions(member)
  const [version] = await db.select({ design: versions.design }).from(versions).where(visibleVersion(member, template))
  if (!version) throw new TemplateError(404, 'Template version unavailable.')
  return { ...sourceChoices(version.design), canCopy: canCopy(member) }
}

async function requireBrand(
  catalog: ResourceCatalog,
  member: CatalogMember,
  application: BrandApplication,
  publishing?: ResourceVisibility,
) {
  if (!catalog.brands) throw new TemplateError(503, 'Brand kits are unavailable on this installation.')
  const choices = await catalog.brands.versions(member)
  const selected = choices.find(({ id, version }) => id === application.kit.id && version === application.kit.version)
  if (
    !selected ||
    (publishing === 'platform' && selected.visibility !== 'platform') ||
    (publishing === 'organization' && selected.visibility === 'personal')
  )
    throw new TemplateError(403, 'The selected brand version is unavailable for this template.')
  return catalog.brands
}

export async function publish(
  catalog: ResourceCatalog,
  member: CatalogMember,
  input: TemplatePublish,
): Promise<TemplateSummary> {
  const { canvasId, id, visibility, selection, name, ...metadata } = input
  async function checkPublisher() {
    const { scopes } = await permissions(member)
    if (!scopes.includes(visibility)) throw new TemplateError(403, 'You cannot publish to this audience.')
    await requireSource(member, canvasId)
  }
  await checkPublisher()
  const workspaceId = visibility === 'platform' ? null : member.workspaceId
  let version = 1
  if (id) {
    const [existing] = await db
      .select({ version: versions.version })
      .from(versions)
      .where(
        and(
          eq(versions.id, id),
          eq(versions.publisher, member.userId),
          eq(versions.visibility, visibility),
          workspaceId ? eq(versions.workspaceId, workspaceId) : isNull(versions.workspaceId),
        ),
      )
      .orderBy(desc(versions.version))
      .limit(1)
    if (!existing) throw new TemplateError(403, 'You cannot update this template.')
    version = existing.version + 1
  }
  if (metadata.brand) await requireBrand(catalog, member, metadata.brand, visibility)
  const design = await store.withCanvas(canvasId, async (source) => {
    if (!source) throw new TemplateError(404, 'Canvas unavailable.')
    return snapshot(source, selection)
  })
  const details = { ...metadata, frames: design.frames.map((f) => f.name), pages: design.pages!.map((p) => p.name) }
  if (
    [
      name,
      details.description,
      details.category,
      details.lesson?.id ?? '',
      ...details.tags,
      ...details.frames,
      ...details.pages,
    ].some((text) => text.includes(canvasId))
  )
    throw new TemplateError(400, 'Remove the source canvas ID from catalog text.')
  const item = { id: id ?? nanoid(), version, name, visibility }
  const pinned = await copyFiles(design, member.userId, { canvasId })
  try {
    await checkPublisher()
    const [saved] = await db
      .insert(versions)
      .values({
        ...item,
        publisher: member.userId,
        workspaceId,
        design,
        details,
        files: pinned.files,
      })
      .onConflictDoNothing()
      .returning({ id: versions.id })
    if (!saved) throw new TemplateError(409, 'A version was published concurrently. Reload and retry.')
    return { ...item, ...details, canPublish: true }
  } catch (error) {
    await pinned.discard()
    throw error
  }
}

async function restore(catalog: ResourceCatalog, member: CatalogMember, input: TemplateInstance) {
  const { userId, workspaceId } = member
  const { template, requestId, name } = input
  const { by } = await permissions(member)
  const home = privateHome(member)
  const [version] = await db
    .select({ design: versions.design, files: versions.files, details: versions.details })
    .from(versions)
    .where(visibleVersion(member, template))
  if (!version) throw new TemplateError(404, 'Template version unavailable.')
  const design = input.selection
    ? { ...version.design, ...(await selectDesign(version.design, input.selection)) }
    : version.design
  const brand = input.brand ?? version.details.brand
  const provider = brand && (await requireBrand(catalog, member, brand))
  const workspace = workspaceId ?? ''
  const request = and(eq(copies.userId, userId), eq(copies.workspace, workspace), eq(copies.requestId, requestId))
  const canvasId = nanoid(10)
  // The validated subset is already in publication order. A caller retrying
  // the same request ID may have enumerated its pages or frames differently.
  const payload = JSON.stringify({
    ...input,
    selection: input.selection && {
      pageIds: design.pages!.map((page) => page.id),
      frameIds: design.frames.map((frame) => frame.id),
    },
  })
  const [claimed] = await db
    .insert(copies)
    .values({ userId, workspace, requestId, canvasId, input: payload })
    .onConflictDoNothing()
    .returning({ id: copies.canvasId })
  if (!claimed) {
    const [prior] = await db.select().from(copies).where(request)
    if (!prior || prior.input !== payload || !prior.ready) throw new TemplateError(409, 'Request already in use.')
    const [existing] = await db
      .select({ owner: canvases.ownerId, workspace: canvases.workspaceId })
      .from(canvases)
      .where(eq(canvases.id, prior.canvasId))
    if (
      existing?.owner !== userId ||
      existing.workspace !== (home ?? null) ||
      !(await canEditCanvas(userId, { id: prior.canvasId }))
    )
      throw new TemplateError(404, 'The previous copy is unavailable.')
    return { canvasId: prior.canvasId }
  }

  let copied: Awaited<ReturnType<typeof copyFiles>> | undefined
  let saved = false
  try {
    const now = Date.now()
    const sourceFrames = input.selection && new Set(version.design.frames.map((frame) => frame.id))
    rekey(design, canvasId, by, now, sourceFrames)
    copied = await copyFiles(design, userId, { files: version.files })
    design.name = name
    design.ownerId = userId
    design.workspaceId = home
    await permissions(member)
    privateHome(member)
    if (copied.files.length)
      await db.insert(assets).values(
        copied.files.map((file) => ({
          ...file,
          canvasId,
          ownerId: userId,
          uploadedBy: by,
          createdAt: now,
          describeSkipped: 'inline',
        })),
      )
    placeCanvas(design)
    await saveCanvasCopy(design)
    saved = true
    if (brand && provider) await provider.apply(member, canvasId, brand)
    await db.update(copies).set({ ready: true }).where(request)
    return { canvasId }
  } catch (error) {
    if (saved) {
      await deleteCanvasRow(canvasId)
      if (!transaction(() => store.deleteCanvas(canvasId))) deleteCanvas(canvasId, design.frameStore === 'actor')
    }
    await db.delete(assets).where(eq(assets.canvasId, canvasId))
    await copied?.discard()
    await db.delete(copies).where(request)
    throw error
  }
}

export function templateCatalog(catalog: ResourceCatalog): TemplateCatalog {
  // Coalesce overlapping retries here. The database key also survives restarts
  // and prevents two application processes from creating separate copies.
  const pending = new Map<string, Promise<{ canvasId: string }>>()
  return {
    async versions(member) {
      await permissions(member)
      return db.select(choice).from(versions).where(visibleTo(member)).orderBy(versions.name, desc(versions.version))
    },
    async instantiate(member, body) {
      const input = instance.parse(body)
      const key = JSON.stringify([member.userId, member.workspaceId, input.requestId])
      const previous = pending.get(key)
      if (previous) await previous.catch(() => {})
      const operation = restore(catalog, member, input)
      pending.set(key, operation)
      try {
        return await operation
      } finally {
        if (pending.get(key) === operation) pending.delete(key)
      }
    },
  }
}
