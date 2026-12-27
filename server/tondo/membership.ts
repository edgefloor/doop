import type { ConnectionOrganization } from '../../shared/agentConnections.ts'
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
import { seatPriorities } from '../db/teams.ts'
import { env } from '../env.ts'
import { recordActivity } from './activity.ts'
import { checkProducts } from './whop.ts'
import { subjectPattern } from './config.ts'

export const scope = new AsyncLocalStorage<{ userId: string; workspaceId: string }>()
export const scopedTo = (userId: string | undefined, workspaceId: string) => {
  const s = scope.getStore()
  return !s || s.userId !== userId || s.workspaceId === workspaceId
}
export class MembershipError extends Error {}
export class WhopLinkRequired extends MembershipError {}
export const verificationTtl = 300_000
const checks = new Map<string, Promise<void>>()

export function defaultStudioName(name: string) {
  return (name.trim().split(/\s+/)[0] || 'My').slice(0, 60) + '’s Studio'
}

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
        name: defaultStudioName(identity.name),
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
      if (verified.capacity < record.capacity) {
        const assigned = await tx.$count(members, eq(members.workspaceId, workspaceId))
        // All reservations have the same lifetime. Keep the oldest live ones that still fit.
        const excess = tx
          .select({ id: invites.id })
          .from(invites)
          .where(and(eq(invites.workspaceId, workspaceId), gt(invites.expiresAt, Date.now())))
          .orderBy(invites.expiresAt, invites.id)
          .offset(Math.max(0, verified.capacity - assigned))
        const released = await tx.delete(invites).where(inArray(invites.id, excess)).returning({ id: invites.id })
        if (released.length) await recordActivity(tx, workspaceId, userId, 'released', String(released.length))
      }
    }
    await tx
      .update(access)
      .set({ ...verified, workspaceId, expiresAt: now + verificationTtl, revision: record.revision + 1 })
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
export function activeSeat(workspaceId?: string) {
  // For a whole roster, use the known workspace to rank the team once.
  return sql<boolean>`${members.userId} in (
    select retained.user_id from whop_access a cross join lateral (
      select m.user_id from workspace_members m
      left join ${seatPriorities} p on p.workspace_id=m.workspace_id and p.user_id=m.user_id
      where m.workspace_id=a.workspace_id
      order by (m.user_id=a.user_id) desc, (p.user_id is not null) desc, m.added_at, m.user_id
      limit a.capacity
    ) retained
    where a.workspace_id = ${workspaceId ?? members.workspaceId} and a.expires_at > ${Date.now()} and a.capacity > 0
  )`
}
export async function organizations(userId: string, tx: Db | Tx = db) {
  return tx
    .select({ id: orgs.id, name: orgs.name, role: members.role, capacity: access.capacity })
    .from(members)
    .innerJoin(orgs, eq(orgs.id, members.workspaceId))
    .innerJoin(access, eq(access.workspaceId, orgs.id))
    .where(and(eq(members.userId, userId), activeSeat()))
    .orderBy(members.addedAt, orgs.id)
}

export async function selectedOrganization(userId: string, tx: Db | Tx, preferred: string | null) {
  const orgs = await organizations(userId, tx)
  const selected = orgs.find((o) => o.id === preferred) ?? orgs[0]
  return { orgs, selected }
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
  return { ...(await selectedOrganization(userId, db, own?.selected ?? null)), unavailable }
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export async function roster(tx: Tx | Db, workspaceId: string) {
  const seats = await tx
    .select({
      id: members.userId,
      name: user.name,
      role: members.role,
      active: activeSeat(workspaceId),
      priority: sql<boolean>`${seatPriorities.userId} is not null`,
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .leftJoin(
      seatPriorities,
      and(eq(seatPriorities.workspaceId, members.workspaceId), eq(seatPriorities.userId, members.userId)),
    )
    .where(eq(members.workspaceId, workspaceId))
    .orderBy(members.addedAt, members.userId)
  const pending = await tx
    .select()
    .from(invites)
    .where(and(eq(invites.workspaceId, workspaceId), gt(invites.expiresAt, Date.now())))
  return { seats, pending }
}

/** Resolve an explicit choice without changing the organization selected in other tabs. */
export async function connectionOrganization(userId: string, workspaceId: unknown) {
  if (!env.TONDO_HOSTED) return null
  const current = scope.getStore()
  if (current?.userId !== userId) throw new MembershipError('Select an organization')
  const id = workspaceId === undefined ? current.workspaceId : workspaceId
  const org = (await organizations(userId)).find((o) => o.id === id)
  if (!org) throw new MembershipError('Choose an active organization.')
  return { id: org.id, name: org.name }
}

/** Resolve credentials against their own bindings, independent of the current selection. */
export async function credentialOrganizations(userId: string) {
  const result = new Map<string, ConnectionOrganization>()
  if (!env.TONDO_HOSTED) return result
  const rows = await db
    .select({ credential: bindings.credential, id: orgs.id, name: orgs.name })
    .from(bindings)
    .innerJoin(orgs, eq(orgs.id, bindings.workspaceId))
    .innerJoin(members, and(eq(members.workspaceId, bindings.workspaceId), eq(members.userId, bindings.userId)))
    .where(and(eq(bindings.userId, userId), activeSeat()))
  for (const { credential, id, name } of rows) result.set(credential, { id, name })
  return result
}

export async function bindCredential(tx: Tx, userId: string, credential: string, workspaceId: string) {
  // Serialize with offboarding, then recheck the selected seat in this transaction.
  await tx.select({ id: access.userId }).from(access).where(eq(access.workspaceId, workspaceId)).for('share')
  const [seat] = await tx
    .select({ id: members.userId })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId), activeSeat(workspaceId)))
  if (!seat) throw new MembershipError('Organization unavailable')
  await tx.insert(bindings).values({ userId, workspaceId, credential })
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
