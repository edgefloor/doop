import { and, eq, gt, isNotNull, or } from 'drizzle-orm'
import { canvasesAllowing } from '../access.ts'
import { db } from '../db/index.ts'
import { canvases, ownershipOffers, whopAccess, whopShared, workspaceMembers, workspaces } from '../db/schema.ts'
import { store } from '../store.ts'
import { recentActivity, recordActivity } from './activity.ts'
import { activeSeat, MembershipError, roster, syncMembership } from './membership.ts'

/** In hosted mode a workspace is also home to private work. Never use an
 * unfiltered workspace listing (even for admins) to build the library. */
export async function organizationDetails(userId: string, workspaceId: string) {
  const [viewer] = await db
    .select({ role: workspaceMembers.role, libraryPublish: workspaces.libraryPublish })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId), activeSeat()))
  if (!viewer) throw new MembershipError('Organization unavailable')
  const manage = viewer.role === 'owner' || viewer.role === 'admin'
  const [rows, offer, people, activity] = await Promise.all([
    db
      .select({ id: canvases.id, name: canvases.name, shared: whopShared.canvasId, ownerId: canvases.ownerId })
      .from(canvases)
      .leftJoin(whopShared, and(eq(whopShared.canvasId, canvases.id), eq(whopShared.workspaceId, workspaceId)))
      .where(
        and(eq(canvases.workspaceId, workspaceId), or(eq(canvases.ownerId, userId), isNotNull(whopShared.canvasId))),
      )
      .orderBy(canvases.name),
    db
      .select({ userId: ownershipOffers.userId, expiresAt: ownershipOffers.expiresAt })
      .from(ownershipOffers)
      .where(
        and(
          eq(ownershipOffers.workspaceId, workspaceId),
          gt(ownershipOffers.expiresAt, Date.now()),
          viewer.role === 'owner' ? undefined : eq(ownershipOffers.userId, userId),
        ),
      ),
    manage ? roster(db, workspaceId) : undefined,
    manage ? recentActivity(workspaceId) : undefined,
  ])
  const visible = await canvasesAllowing(
    userId,
    rows.map((r) => r.id),
  )
  const projects = rows
    .filter((r) => visible.has(r.id))
    .map(({ ownerId, ...project }) => ({ ...project, mine: ownerId === userId }))
  return { projects, ...people, activity, offer: offer[0], adminsOnly: viewer.libraryPublish === 'admins' }
}

export async function updateOrganization(
  userId: string,
  workspaceId: string,
  op: 'rename' | 'library' | 'share' | 'unshare' | 'handoff',
  target: string,
) {
  const recipient = await db.transaction(async (tx) => {
    // Same lock as seats, offboarding and entitlement changes.
    const [payer] = await tx.select().from(whopAccess).where(eq(whopAccess.workspaceId, workspaceId)).for('update')
    const [viewer] = await tx
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId), activeSeat()))
    if (!payer || !viewer) throw new MembershipError('Organization unavailable')
    const manage = viewer.role === 'owner' || viewer.role === 'admin'
    if (op === 'rename' || op === 'library') {
      if (!manage) throw new MembershipError('Only owners and admins can change organization settings')
      const name = target.trim()
      if (op === 'rename' && (!name || name.length > 80)) throw new MembershipError('Enter an organization name')
      if (op === 'library' && target !== 'everyone' && target !== 'admins') throw new MembershipError('Invalid policy')
      const update = op === 'rename' ? { name } : { libraryPublish: target === 'admins' ? 'admins' : null }
      await tx
        .update(workspaces)
        .set({ ...update, updatedAt: Date.now() })
        .where(eq(workspaces.id, workspaceId))
      await recordActivity(tx, workspaceId, userId, op, name)
      return
    }
    const [canvas] = await tx
      .select({ owner: canvases.ownerId })
      .from(canvases)
      .where(and(eq(canvases.id, target), eq(canvases.workspaceId, workspaceId)))
      .for('update')
    if (!canvas?.owner) throw new MembershipError('Canvas unavailable')
    const mine = canvas.owner === userId
    if (op === 'unshare') {
      if (!mine && !manage) throw new MembershipError('Cannot change sharing')
      const removed = await tx
        .delete(whopShared)
        .where(and(eq(whopShared.workspaceId, workspaceId), eq(whopShared.canvasId, target)))
        .returning()
      if (!removed.length) throw new MembershipError('Canvas unavailable')
    } else {
      if (!mine) throw new MembershipError('Only the canvas owner can share it')
      if (op === 'handoff') {
        if (payer.userId === userId) throw new MembershipError('Already owned by the organization owner')
        await tx.update(canvases).set({ ownerId: payer.userId }).where(eq(canvases.id, target))
      }
      await tx.insert(whopShared).values({ workspaceId, canvasId: target }).onConflictDoNothing()
    }
    await recordActivity(tx, workspaceId, userId, op, '')
    return op === 'handoff' ? payer.userId : undefined
  })
  if (recipient) {
    const live = store.canvasIfLoaded(target)
    if (live?.ownerId === userId && live.workspaceId === workspaceId) live.ownerId = recipient
  }
  await syncMembership()
}
