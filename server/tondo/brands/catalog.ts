import { and, desc, eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { BrandLink, BrandSave, BrandSnapshot } from '../../../shared/brands.ts'
import type { ResourceVersion } from '../../../shared/tondoResources.ts'
import { canAccessCanvas, canEditCanvas } from '../../access.ts'
import { user } from '../../db/auth-schema.ts'
import { db } from '../../db/index.ts'
import { workspaceMembers, workspaces } from '../../db/schema.ts'
import { env } from '../../env.ts'
import { store } from '../../store.ts'
import type { CatalogMember } from '../catalog.ts'
import { activeSeat, scope } from '../membership.ts'
import { kitImages } from './assets.ts'
import { brandComponents, brandGuide, validatedSave } from './content.ts'
import { BrandError } from './errors.ts'
import { brandPermissions } from './member.ts'
import { visible } from './visibility.ts'
import { brandLinks, brandAssetRefs, brandVersions as kits } from './schema.ts'

export async function checkMember({ userId, workspaceId }: CatalogMember) {
  const session = scope.getStore()
  if (env.TONDO_HOSTED && (!workspaceId || session?.workspaceId !== workspaceId || session.userId !== userId))
    throw new BrandError(403, 'Organization access required')
  const [person] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId))
  if (!person) throw new BrandError(403, 'Account unavailable')
  if (workspaceId !== null) {
    const [seat] = await db
      .select({ id: workspaces.id })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          env.TONDO_HOSTED ? activeSeat() : undefined,
        ),
      )
    if (!seat) throw new BrandError(403, 'Workspace access required')
  }
  return person
}

export async function checkCanvas(member: CatalogMember, canvasId: string, edit: boolean) {
  const allowed = edit ? canEditCanvas : canAccessCanvas
  if (!(await allowed(member.userId, { id: canvasId }))) throw new BrandError(403, 'Canvas access required')
  const canvas = await store.open(canvasId)
  if (!canvas || (canvas.workspaceId ?? null) !== member.workspaceId) throw new BrandError(404, 'Canvas unavailable')
  return canvas
}

const choice = { id: kits.id, version: kits.version, name: kits.name, visibility: kits.visibility }
export async function versions(member: CatalogMember) {
  await checkMember(member)
  return db.select(choice).from(kits).where(visible(member)).orderBy(kits.name, kits.id, desc(kits.version))
}

export async function snapshot(member: CatalogMember, kit: ResourceVersion): Promise<BrandSnapshot> {
  const [row] = await db
    .select({ ...choice, content: kits.content })
    .from(kits)
    .where(and(visible(member), eq(kits.id, kit.id), eq(kits.version, kit.version)))
  if (!row) throw new BrandError(404, 'Brand version unavailable')
  return row
}

export async function read(member: CatalogMember, kit: ResourceVersion) {
  await checkMember(member)
  return snapshot(member, kit)
}

export async function save(member: CatalogMember, raw: BrandSave): Promise<BrandSnapshot> {
  await checkMember(member)
  const { base, name, visibility, content } = validatedSave(raw)
  if (visibility !== 'personal' && !(await brandPermissions(member))[visibility])
    throw new BrandError(403, 'You cannot publish to this catalog')
  if (base) {
    const previous = await snapshot(member, base)
    if (previous.visibility !== visibility) throw new BrandError(409, 'Save a new kit to change visibility')
  }
  const kit = { id: base?.id ?? nanoid(), version: (base?.version ?? 0) + 1, name, visibility, content }
  const files = await kitImages(content, '', member)
  brandGuide(kit, files.urls)
  brandComponents(content, files.urls)
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(kits)
      .values({
        ...kit,
        ownerId: member.userId,
        workspaceId: visibility === 'platform' ? null : member.workspaceId,
      })
      .onConflictDoNothing()
      .returning({ id: kits.id })
    if (!created) throw new BrandError(409, 'A newer brand version exists. Reload before saving.')
    if (files.urls.size)
      await tx
        .insert(brandAssetRefs)
        .values([...files.urls.keys()].map((assetId) => ({ assetId, resourceId: kit.id, version: kit.version })))
  })
  return kit
}

export async function currentLink(canvasId: string) {
  const [row] = await db.select().from(brandLinks).where(eq(brandLinks.canvasId, canvasId))
  return row
}

export async function link(member: CatalogMember, canvasId: string): Promise<BrandLink | null> {
  await checkMember(member)
  await checkCanvas(member, canvasId, false)
  const current = await currentLink(canvasId)
  if (!current) return null
  const [latest] = await db
    .select({ version: kits.version })
    .from(kits)
    .where(and(visible(member), eq(kits.id, current.kitId)))
    .orderBy(desc(kits.version))
    .limit(1)
  return latest ? { kit: { id: current.kitId, version: current.version }, latest: latest.version } : null
}
