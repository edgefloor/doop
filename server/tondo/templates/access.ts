import type { Request } from 'express'
import { and, eq, isNull, or } from 'drizzle-orm'
import type { ResourceVisibility } from '../../../shared/tondoResources.ts'
import { canEditCanvas, isAdmin } from '../../access.ts'
import { user } from '../../db/auth-schema.ts'
import { db } from '../../db/index.ts'
import { canvases, templateVersions as versions, workspaceMembers } from '../../db/schema.ts'
import { env } from '../../env.ts'
import { getWorkspace, isActive, personalCanvasHome } from '../../workspaces.ts'
import type { CatalogMember } from '../catalog.ts'
import { activeSeat, scope } from '../membership.ts'

export class TemplateError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function sessionMember(req: Request): CatalogMember {
  if (!req.user) throw new TemplateError(401, 'Sign in to use templates.')
  const requested = req.query.workspaceId
  if (requested !== undefined && (typeof requested !== 'string' || !requested || requested.length > 128))
    throw new TemplateError(400, 'Invalid workspace.')
  const selected = scope.getStore()
  if (
    env.TONDO_HOSTED &&
    (!selected || selected.userId !== req.user.id || (requested && requested !== selected.workspaceId))
  )
    throw new TemplateError(403, 'Select an active organization.')
  return { userId: req.user.id, workspaceId: selected?.workspaceId ?? requested ?? null }
}

/** Revalidate even for callers coming through another catalog instead of Express. */
export async function permissions({ userId, workspaceId }: CatalogMember) {
  const [person] = await db
    .select({ role: user.role, name: user.name, banned: user.banned })
    .from(user)
    .where(eq(user.id, userId))
  if (!person || person.banned) throw new TemplateError(403, 'Account unavailable.')
  const scopes: ResourceVisibility[] = ['personal']
  const selected = scope.getStore()
  if (env.TONDO_HOSTED && (!workspaceId || selected?.userId !== userId || selected.workspaceId !== workspaceId))
    throw new TemplateError(403, 'Select an active organization.')
  if (workspaceId !== null) {
    const [seat] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          env.TONDO_HOSTED ? activeSeat() : undefined,
        ),
      )
    const workspace = getWorkspace(workspaceId)
    if (!seat || !workspace || !isActive(workspace)) throw new TemplateError(403, 'Workspace unavailable.')
    if (seat.role === 'owner' || seat.role === 'admin') scopes.push('organization')
  }
  if (isAdmin(person)) scopes.push('platform')
  return { scopes, by: person.name }
}

export function visibleTo({ userId, workspaceId }: CatalogMember) {
  const here = workspaceId ? eq(versions.workspaceId, workspaceId) : isNull(versions.workspaceId)
  return or(
    eq(versions.visibility, 'platform'),
    and(here, eq(versions.visibility, 'personal'), eq(versions.publisher, userId)),
    workspaceId ? and(here, eq(versions.visibility, 'organization')) : undefined,
  )
}

export async function requireSource(member: CatalogMember, id: string) {
  const [source] = await db
    .select({ owner: canvases.ownerId, workspace: canvases.workspaceId })
    .from(canvases)
    .where(eq(canvases.id, id))
  if (
    source?.owner !== member.userId ||
    source.workspace !== member.workspaceId ||
    !(await canEditCanvas(member.userId, { id }))
  )
    throw new TemplateError(403, 'Only the owner can publish this canvas in its workspace.')
}

/** The independent server grants the whole workspace access at its root.
 * Only hosted workspaces keep an unshared canvas private to its creator. */
export function canCopy(member: CatalogMember) {
  return env.TONDO_HOSTED || !personalCanvasHome(member.userId)
}

export function privateHome(member: CatalogMember) {
  if (!canCopy(member)) throw new TemplateError(403, 'Your workspace does not allow private personal canvases.')
  return env.TONDO_HOSTED ? member.workspaceId! : undefined
}
