import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db, type Db } from '../db/index.ts'
import { account, user } from '../db/auth-schema.ts'
import {
  whopAccess as access,
  whopEvents,
  whopInvitations as invites,
  whopConnections as bindings,
  workspaceMembers as members,
  workspaces as orgs,
} from '../db/schema.ts'
import { env } from '../env.ts'
import { checkProducts } from './whop.ts'
import { subjectPattern } from './config.ts'

export const scope = new AsyncLocalStorage<{ userId: string; workspaceId: string }>()
export const scopedTo = (userId: string | undefined, workspaceId: string) => {
  const s = scope.getStore()
  return !s || s.userId !== userId || s.workspaceId === workspaceId
}
export class MembershipError extends Error {}
export class WhopLinkRequired extends MembershipError {}
const ttl = 300_000
const checks = new Map<string, Promise<void>>()

/** Serialize projection updates, never hold a transaction over Whop I/O.
 * A webhook changes the revision, invalidating a lookup already in flight. */
export async function refresh(userId: string, force = false) {
  const pending = checks.get(userId)
  if (pending) return pending
  const task = refreshOnce(userId, force).finally(() => checks.delete(userId))
  checks.set(userId, task)
  return task
}
async function refreshOnce(userId: string, force: boolean) {
  const [identity] = await db
    .select({ subject: account.accountId, name: user.name })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(account.providerId, 'whop'), eq(account.userId, userId)))
  if (!identity) throw new WhopLinkRequired('Connect your Whop account')
  if (!subjectPattern.test(identity.subject)) throw new MembershipError('Invalid Whop account')
  await db.insert(access).values({ userId, subject: identity.subject }).onConflictDoNothing()
  const [before] = await db.select().from(access).where(eq(access.userId, userId))
  if (!before || before.subject !== identity.subject) throw new MembershipError('Whop identity mismatch')
  const now = Date.now()
  if (!force && before.expiresAt > now) return
  const verified = await checkProducts(identity.subject)
  let created = false
  await db.transaction(async (tx) => {
    const [record] = await tx.select().from(access).where(eq(access.userId, userId)).for('update')
    if (!record || record.revision !== before.revision) return
    let workspaceId = record.workspaceId
    if (verified.capacity && !workspaceId) {
      workspaceId = nanoid(10)
      await tx.insert(orgs).values({
        id: workspaceId,
        ownerId: userId,
        name: (identity.name.trim().split(/\s+/)[0] || 'My').slice(0, 60) + '’s Studio',
        personalCanvases: 'off',
        linkSharing: 'off',
        createdAt: now,
        updatedAt: now,
      })
      await tx.insert(members).values({ workspaceId, userId, role: 'owner', addedBy: userId, addedAt: now })
      created = true
    }
    if (workspaceId && verified.capacity !== record.capacity) {
      await tx
        .update(orgs)
        .set({ seats: verified.capacity, seatsBought: verified.capacity, updatedAt: now })
        .where(eq(orgs.id, workspaceId))
      // A reduced bundle keeps the oldest seats. Reservations are always released first.
      if (verified.capacity < record.capacity) await tx.delete(invites).where(eq(invites.workspaceId, workspaceId))
    }
    await tx
      .update(access)
      .set({ ...verified, workspaceId, expiresAt: now + ttl, revision: record.revision + 1 })
      .where(eq(access.userId, userId))
  })
  if (created || verified.capacity !== before.capacity) await syncMembership()
}
export async function syncMembership() {
  const { hydrateWorkspaces } = await import('../workspaces.ts')
  await hydrateWorkspaces()
  const { forgetPeopleAccess } = await import('../accessReads.ts')
  forgetPeopleAccess()
  const { recheckOpenAccess } = await import('../realtime/access.ts')
  await scope.exit(() => recheckOpenAccess())
}

export async function invalidate(eventId: string, subject: string) {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(whopEvents)
      .values({ id: eventId, receivedAt: Date.now() })
      .onConflictDoNothing()
      .returning()
    if (!inserted.length) return
    const [row] = await tx
      .update(access)
      .set({ expiresAt: 0, revision: sql`${access.revision}+1` })
      .where(eq(access.subject, subject))
      .returning({ userId: access.userId })
    return row?.userId
  })
}

/** Only assigned seats under the current cap. Preserve suspended assignments for renewal. */
export function activeSeat() {
  return sql`exists (select 1 from whop_access a
 where a.workspace_id = ${members.workspaceId} and a.expires_at > ${Date.now()} and a.capacity > 0
 and (a.user_id = ${members.userId} or (
    select count(*) from workspace_members m where m.workspace_id=a.workspace_id and m.user_id<>a.user_id
    and (m.added_at,m.user_id) <= (${members.addedAt},${members.userId})
 ) < a.capacity))`
}
export async function organizations(userId: string) {
  return db
    .select({ id: orgs.id, name: orgs.name, role: members.role, capacity: access.capacity })
    .from(members)
    .innerJoin(orgs, eq(orgs.id, members.workspaceId))
    .innerJoin(access, eq(access.workspaceId, orgs.id))
    .where(and(eq(members.userId, userId), activeSeat()))
    .orderBy(members.addedAt, orgs.id)
}

export async function membership(userId: string, force = false) {
  let unavailable = false
  const [own] = await db.select().from(access).where(eq(access.userId, userId))
  if (force || !own || own.expiresAt <= Date.now()) {
    try {
      await refresh(userId, force)
    } catch (e) {
      if (e instanceof MembershipError) throw e
      unavailable = true
    }
  }
  const sponsors = await db
    .select({ id: access.userId, expiresAt: access.expiresAt })
    .from(members)
    .innerJoin(access, eq(access.workspaceId, members.workspaceId))
    .where(eq(members.userId, userId))
  await Promise.all(
    sponsors
      .filter((s) => s.id !== userId && s.expiresAt <= Date.now())
      .map(async (s) => {
        try {
          await refresh(s.id)
        } catch {
          unavailable = true
        }
      }),
  )
  const orgs = await organizations(userId)
  const selected = orgs.find((o) => o.id === own?.selected) ?? orgs[0]
  return { orgs, selected, unavailable }
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export async function roster(tx: Tx | Db, workspaceId: string) {
  const seats = await tx
    .select({ id: members.userId, name: user.name, role: members.role, active: activeSeat() })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .where(eq(members.workspaceId, workspaceId))
    .orderBy(members.addedAt, members.userId)
  const pending = await tx
    .select()
    .from(invites)
    .where(and(eq(invites.workspaceId, workspaceId), gt(invites.expiresAt, Date.now())))
  return { seats, pending }
}

export async function changeSeat(
  userId: string,
  workspaceId: string,
  op: 'invite' | 'cancel' | 'remove' | 'accept',
  target: string,
) {
  if (op === 'accept') {
    const [payer] = await db
      .select({ id: access.userId, expiresAt: access.expiresAt })
      .from(invites)
      .innerJoin(access, eq(access.workspaceId, invites.workspaceId))
      .where(and(eq(invites.workspaceId, workspaceId), eq(invites.id, target), gt(invites.expiresAt, Date.now())))
    if (payer && payer.expiresAt <= Date.now()) await refresh(payer.id)
  }
  await db.transaction(async (tx) => {
    const [owner] = await tx.select().from(access).where(eq(access.workspaceId, workspaceId)).for('update')
    if (!owner || owner.expiresAt <= Date.now() || !owner.capacity)
      throw new MembershipError('Organization unavailable')
    if (op !== 'accept' && owner.userId !== userId) throw new MembershipError('Only the owner can manage seats')
    const { seats, pending } = await roster(tx, workspaceId)
    const now = Date.now()
    if (op === 'remove') {
      if (target === owner.userId || !seats.some((s) => s.id === target))
        throw new MembershipError('Cannot remove this member')
      await tx.delete(members).where(and(eq(members.workspaceId, workspaceId), eq(members.userId, target)))
      await tx.delete(bindings).where(and(eq(bindings.workspaceId, workspaceId), eq(bindings.userId, target)))
    } else if (op === 'invite') {
      if (!subjectPattern.test(target) || target.length > 100)
        throw new MembershipError('Enter the recipient’s Whop user ID')
      if (seats.length + pending.length >= owner.capacity) throw new MembershipError('No seats available')
      const [already] = await tx
        .select()
        .from(access)
        .where(
          and(
            eq(access.subject, target),
            inArray(
              access.userId,
              seats.map((s) => s.id),
            ),
          ),
        )
      if (already || pending.some((p) => p.subject === target)) throw new MembershipError('Already a member or invited')
      await tx.delete(invites).where(and(eq(invites.workspaceId, workspaceId), eq(invites.subject, target)))
      await tx.insert(invites).values({ id: nanoid(32), workspaceId, subject: target, expiresAt: now + 7 * 86400000 })
    } else {
      const invite = pending.find((p) => p.id === target)
      if (!invite) throw new MembershipError('Invitation unavailable')
      if (op === 'accept') {
        const [person] = await tx.select().from(access).where(eq(access.userId, userId))
        if (
          !person ||
          person.subject !== invite.subject ||
          invite.expiresAt <= now ||
          seats.length >= owner.capacity ||
          seats.some((s) => s.id === userId)
        )
          throw new MembershipError('No matching invitation or available seat')
        await tx.insert(members).values({ workspaceId, userId, addedBy: owner.userId, role: 'member', addedAt: now })
        await tx.update(access).set({ selected: workspaceId }).where(eq(access.userId, userId))
      }
      await tx.delete(invites).where(eq(invites.id, target))
    }
  })
  await syncMembership()
}

export async function bindCredential(userId: string, credential: string) {
  if (!env.TONDO_HOSTED) return
  const s = scope.getStore()
  if (!s || s.userId !== userId) throw new MembershipError('Select an organization')
  await db
    .insert(bindings)
    .values({ ...s, credential })
    .onConflictDoNothing()
  const [row] = await db
    .select()
    .from(bindings)
    .where(and(eq(bindings.userId, userId), eq(bindings.credential, credential)))
  if (row?.workspaceId !== s.workspaceId) throw new MembershipError('This connection belongs to another organization')
}
export async function credentialScope(userId: string, credential: string) {
  const [row] = await db
    .select()
    .from(bindings)
    .where(and(eq(bindings.userId, userId), eq(bindings.credential, credential)))
  if (!row) return
  const { orgs } = await membership(userId)
  if (orgs.some((o) => o.id === row.workspaceId)) return { userId, workspaceId: row.workspaceId }
}

export async function refreshLiveSeats(users: string[]) {
  if (!users.length) return
  const payers = await db
    .selectDistinct({ id: access.userId, expiresAt: access.expiresAt })
    .from(members)
    .innerJoin(access, eq(access.workspaceId, members.workspaceId))
    .where(inArray(members.userId, users))
  await Promise.allSettled(payers.filter((p) => p.expiresAt <= Date.now() + 30000).map((p) => refresh(p.id, true)))
}
