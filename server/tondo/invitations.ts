import { and, eq, gt, isNull, lte, or } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { account } from '../db/auth-schema.ts'
import { db, type Db } from '../db/index.ts'
import {
  whopAccess as access,
  whopInvitations as invites,
  workspaceMembers as members,
  workspaces,
} from '../db/schema.ts'
import { recordActivity } from './activity.ts'
import { subjectPattern } from './config.ts'
import { MembershipError, refresh, roster, syncMembership } from './membership.ts'

const lifetime = 7 * 24 * 60 * 60 * 1000
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// A sponsored member needs a linked Whop identity, even with no personal subscription.
async function recipient(conn: Db | Tx, userId: string) {
  const [person] = await conn
    .select({ subject: access.subject })
    .from(access)
    .innerJoin(account, and(eq(account.userId, access.userId), eq(account.accountId, access.subject)))
    .where(and(eq(access.userId, userId), eq(account.providerId, 'whop')))
  return person && subjectPattern.test(person.subject) ? person.subject : undefined
}

export async function invitationsFor(userId: string, token?: string) {
  const subject = await recipient(db, userId)
  if (!subject) return []
  const link =
    token && /^[\w-]{32}$/.test(token) ? and(eq(invites.id, token), eq(invites.subject, 'link_' + token)) : undefined
  return db
    .select({ id: invites.id, workspaceId: invites.workspaceId, name: workspaces.name, expiresAt: invites.expiresAt })
    .from(invites)
    .innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
    .leftJoin(members, and(eq(members.workspaceId, invites.workspaceId), eq(members.userId, userId)))
    .where(and(isNull(members.userId), gt(invites.expiresAt, Date.now()), or(eq(invites.subject, subject), link)))
    .orderBy(invites.expiresAt)
}

export async function changeInvitation(
  userId: string,
  workspaceId: string,
  op: 'invite' | 'cancel' | 'accept',
  target: string,
): Promise<void> {
  // The membership check refreshes existing seats. A recipient isn't a member yet.
  // Refresh outside the lock, then check both sponsor and reservation again inside it.
  if (op === 'accept') {
    const [payer] = await db
      .select({ id: access.userId, expiresAt: access.expiresAt })
      .from(invites)
      .innerJoin(access, eq(access.workspaceId, invites.workspaceId))
      .where(and(eq(invites.workspaceId, workspaceId), eq(invites.id, target), gt(invites.expiresAt, Date.now())))
    if (!payer) throw new MembershipError('Invitation unavailable')
    if (payer.expiresAt <= Date.now()) {
      try {
        await refresh(payer.id)
      } catch {
        throw new MembershipError('Couldn’t verify the organization’s membership. Please try again.')
      }
    }
  }

  await db.transaction(async (tx) => {
    const [payer] = await tx.select().from(access).where(eq(access.workspaceId, workspaceId)).for('update')
    if (!payer || payer.expiresAt <= Date.now() || payer.capacity <= 0)
      throw new MembershipError('Organization unavailable')
    const { seats, pending } = await roster(tx, workspaceId)
    const actor = seats.find((seat) => seat.id === userId)
    if (op !== 'accept' && (!actor?.active || (actor.role !== 'owner' && actor.role !== 'admin')))
      throw new MembershipError('Only active owners and admins can manage invitations')

    const now = Date.now()
    const reserved = seats.length + pending.length
    if (op === 'invite') {
      if (target && (target.length > 100 || !subjectPattern.test(target)))
        throw new MembershipError('Enter the recipient’s Whop user ID')
      if (reserved >= payer.capacity) throw new MembershipError('No seats available')
      if (target) {
        const [already] = await tx.select({ id: access.userId }).from(access).where(eq(access.subject, target))
        if (seats.some((seat) => seat.id === already?.id) || pending.some((invite) => invite.subject === target))
          throw new MembershipError('Already a member or invited')
      }
      await tx.delete(invites).where(and(eq(invites.workspaceId, workspaceId), lte(invites.expiresAt, now)))
      const id = nanoid(32)
      await tx.insert(invites).values({ id, workspaceId, subject: target || 'link_' + id, expiresAt: now + lifetime })
      await recordActivity(tx, workspaceId, userId, 'invited', target || 'Invite link')
      return
    }

    const invite = pending.find((row) => row.id === target)
    if (!invite || invite.expiresAt <= now) throw new MembershipError('Invitation unavailable')
    const unlocked = invite.subject === 'link_' + invite.id
    if (op === 'cancel') {
      await tx.delete(invites).where(eq(invites.id, invite.id))
      await recordActivity(tx, workspaceId, userId, 'revoked', unlocked ? 'Invite link' : invite.subject)
      return
    }

    const subject = await recipient(tx, userId)
    if (!subject || (!unlocked && invite.subject !== subject) || actor || reserved > payer.capacity)
      throw new MembershipError('No matching invitation or available seat')
    await tx.insert(members).values({ workspaceId, userId, addedBy: payer.userId, role: 'member', addedAt: now })
    await tx.update(access).set({ selected: workspaceId }).where(eq(access.userId, userId))
    // Joining by link also releases any personal reservation this person had here.
    await tx
      .delete(invites)
      .where(and(eq(invites.workspaceId, workspaceId), or(eq(invites.id, invite.id), eq(invites.subject, subject))))
    await recordActivity(tx, workspaceId, userId, 'joined', subject)
  })
  if (op === 'accept') await syncMembership()
}
