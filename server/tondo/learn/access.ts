import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import type { Request } from 'express'
import type { LearnScope } from '../../../shared/learn.ts'
import { isAdmin } from '../../access.ts'
import { db } from '../../db/index.ts'
import { workspaceMembers, workspaces } from '../../db/schema.ts'
import { env } from '../../env.ts'
import type { CatalogMember } from '../catalog.ts'
import { activeSeat, scope } from '../membership.ts'
import { learnInstructors, learnLessons } from './schema.ts'

export function refuse(status: number, message: string): never {
  throw Object.assign(new Error(message), { status, expose: true })
}

export type Reader = {
  member: CatalogMember
  scopes: LearnScope[]
  workspaces: string[]
  teaching: { id: string; name: string }[]
}

export async function reader(req: Request): Promise<Reader> {
  if (!req.user) refuse(401, 'Sign in to use Learn.')
  if (req.impersonatedBy) refuse(403, 'Learn requires your own session.')
  const userId = req.user.id
  const selected = scope.getStore()
  if (env.TONDO_HOSTED && selected?.userId !== userId) refuse(403, 'Membership required.')
  const requested = req.query.workspaceId
  if (requested !== undefined && (typeof requested !== 'string' || !requested)) refuse(400, 'Invalid workspace.')
  const workspaceId = env.TONDO_HOSTED ? selected?.workspaceId : requested
  if (requested && requested !== workspaceId) refuse(403, 'Select this organization first.')
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      role: workspaceMembers.role,
      grant: learnInstructors.userId,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .leftJoin(
      learnInstructors,
      and(eq(learnInstructors.workspaceId, workspaces.id), eq(learnInstructors.userId, workspaceMembers.userId)),
    )
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        workspaceId ? eq(workspaces.id, workspaceId) : undefined,
        env.TONDO_HOSTED ? activeSeat() : undefined,
      ),
    )
  if ((workspaceId || env.TONDO_HOSTED) && !rows.length) refuse(403, 'Membership required.')
  const teaching = rows
    .filter((r) => r.role === 'owner' || r.role === 'admin' || r.grant)
    .map(({ id, name }) => ({ id, name }))
  const scopes: LearnScope[] = []
  if (isAdmin(req.user)) scopes.push('platform')
  if (teaching.length) scopes.push('organization')
  return {
    member: { userId, workspaceId: env.TONDO_HOSTED ? rows[0]!.id : null },
    scopes,
    teaching,
    workspaces: rows.map((r) => r.id),
  }
}

export function visibleTo(reader: Reader, editing = false) {
  return or(
    !editing || reader.scopes.includes('platform') ? isNull(learnLessons.workspaceId) : undefined,
    inArray(learnLessons.workspaceId, editing ? reader.teaching.map((w) => w.id) : reader.workspaces),
  )
}
