import { and, eq, gt, inArray, lte, ne, or } from 'drizzle-orm'
import { account } from '../db/auth-schema.ts'
import { db, type Db } from '../db/index.ts'
import {
  agentOverrides,
  brandVersions,
  brandUploads,
  canvases,
  customAgents,
  folderGrants,
  organizationInstructions,
  learnLessons,
  templateVersions,
  folders,
  fonts,
  skills,
  userGroupMembers,
  userGroups,
  whopAccess as access,
  whopConnections as bindings,
  whopInvitations as invites,
  whopShared,
  workspaceInvites,
  workspaceMembers as members,
  workspaces,
} from '../db/schema.ts'
import { ownershipOffers as offers, seatPriorities as priorities, teamActivity } from '../db/teams.ts'
import { store } from '../store.ts'
import { recordActivity } from './activity.ts'
import {
  activeSeat,
  defaultStudioName,
  MembershipError,
  roster,
  scope,
  selectedOrganization,
  syncMembership,
  verificationTtl,
} from './membership.ts'
import { checkProducts } from './whop.ts'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Operation =
  | 'promote'
  | 'demote'
  | 'remove'
  | 'leave'
  | 'prioritize'
  | 'deprioritize'
  | 'offer'
  | 'takeover'
  | 'withdraw'

const seat = (workspaceId: string, userId: string) =>
  and(eq(members.workspaceId, workspaceId), eq(members.userId, userId))
const priority = (workspaceId: string, userId: string) =>
  and(eq(priorities.workspaceId, workspaceId), eq(priorities.userId, userId))

async function transferShared(tx: Tx, workspaceId: string, userId: string, ownerId: string) {
  const shared = tx.select({ id: whopShared.canvasId }).from(whopShared).where(eq(whopShared.workspaceId, workspaceId))
  const transferred = await tx
    .update(canvases)
    .set({ ownerId })
    .where(and(eq(canvases.workspaceId, workspaceId), eq(canvases.ownerId, userId), inArray(canvases.id, shared)))
    .returning({ id: canvases.id })
  return { transferred, userId, ownerId }
}

async function offboard(tx: Tx, workspaceId: string, userId: string, ownerId: string) {
  const change = await transferShared(tx, workspaceId, userId, ownerId)
  await tx.delete(bindings).where(and(eq(bindings.workspaceId, workspaceId), eq(bindings.userId, userId)))
  await tx.delete(priorities).where(priority(workspaceId, userId))
  await tx.delete(offers).where(and(eq(offers.workspaceId, workspaceId), eq(offers.userId, userId)))
  // A later invitation must not revive the former member's restricted folder grants.
  const groups = tx.select({ id: userGroups.id }).from(userGroups).where(eq(userGroups.workspaceId, workspaceId))
  const folderIds = tx.select({ id: folders.id }).from(folders).where(eq(folders.workspaceId, workspaceId))
  await tx
    .delete(userGroupMembers)
    .where(and(inArray(userGroupMembers.groupId, groups), eq(userGroupMembers.userId, userId)))
  await tx
    .delete(folderGrants)
    .where(
      and(
        inArray(folderGrants.folderId, folderIds),
        eq(folderGrants.principalType, 'user'),
        eq(folderGrants.principalId, userId),
      ),
    )
  await tx.delete(members).where(seat(workspaceId, userId))
  return change
}

// Whop I/O happens before taking any locks. Bind the decision to this exact
// offer and revision so a withdrawal, webhook or competing takeover wins safely.
async function verifyTakeover(userId: string, workspaceId: string) {
  const [offer] = await db
    .select({
      ownerId: offers.ownerId,
      expiresAt: offers.expiresAt,
      subject: access.subject,
      revision: access.revision,
    })
    .from(offers)
    .innerJoin(members, seat(workspaceId, userId))
    .innerJoin(access, eq(access.userId, userId))
    .innerJoin(
      account,
      and(eq(account.userId, userId), eq(account.providerId, 'whop'), eq(account.accountId, access.subject)),
    )
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.userId, userId),
        gt(offers.expiresAt, Date.now()),
        activeSeat(),
      ),
    )
  if (!offer) throw new MembershipError('Ownership offer unavailable')
  const expiresAt = Date.now() + verificationTtl
  const verified = await checkProducts(offer.subject).catch(() => {
    throw new MembershipError('Whop is temporarily unavailable. Try again later.')
  })
  return { offer, verified, expiresAt }
}

// A subscription can create a default studio before its owner confirms an
// offer. Only retire that unused shell. Never give its data to the old payer.
async function retireEmptyStudio(tx: Tx, workspaceId: string, userId: string, name: string) {
  const scope = 'ws:' + workspaceId
  const [studio] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update')
  const [owner] = await tx.select().from(members).where(seat(workspaceId, userId))
  if (
    !studio ||
    studio.ownerId !== userId ||
    owner?.role !== 'owner' ||
    owner.addedBy !== userId ||
    owner.addedAt !== studio.createdAt ||
    studio.name !== defaultStudioName(name) ||
    studio.linkSharing !== 'off' ||
    studio.personalCanvases !== 'off' ||
    studio.stripeSubscriptionId ||
    studio.libraryPublish ||
    studio.approvals ||
    studio.frameStatuses ||
    (await tx.$count(members, and(eq(members.workspaceId, workspaceId), ne(members.userId, userId))))
  )
    throw new MembershipError('You already own another organization')
  for (const table of [
    canvases,
    organizationInstructions,
    learnLessons,
    templateVersions,
    brandVersions,
    brandUploads,
    folders,
    fonts,
    userGroups,
    bindings,
    invites,
    workspaceInvites,
    whopShared,
    offers,
    priorities,
    teamActivity,
  ]) {
    if (await tx.$count(table, eq(table.workspaceId, workspaceId)))
      throw new MembershipError('Your existing studio must be empty')
  }
  for (const table of [customAgents, skills, agentOverrides]) {
    if (await tx.$count(table, eq(table.scope, scope))) throw new MembershipError('Your existing studio must be empty')
  }
  await tx.delete(members).where(seat(workspaceId, userId))
  await tx.delete(workspaces).where(eq(workspaces.id, workspaceId))
}

async function takeover(
  tx: Tx,
  workspaceId: string,
  owner: typeof access.$inferSelect,
  person: typeof access.$inferSelect,
  name: string,
  reserved: number,
  decision: Awaited<ReturnType<typeof verifyTakeover>>,
) {
  const { offer, verified, expiresAt } = decision
  const userId = person.userId
  if (
    offer.ownerId !== owner.userId ||
    offer.subject !== person.subject ||
    person.revision !== offer.revision ||
    expiresAt <= Date.now() ||
    person.subject === owner.subject ||
    person.workspaceId === workspaceId
  )
    throw new MembershipError('Ownership offer or subscription changed. Try again.')
  if (!verified.product || verified.capacity < reserved)
    throw new MembershipError('Your own Whop subscription must cover every assigned and reserved seat')
  const accepted = await tx
    .delete(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.ownerId, owner.userId),
        eq(offers.userId, userId),
        eq(offers.expiresAt, offer.expiresAt),
        gt(offers.expiresAt, Date.now()),
      ),
    )
    .returning()
  if (!accepted.length) throw new MembershipError('Ownership offer unavailable')
  if (person.workspaceId) await retireEmptyStudio(tx, person.workspaceId, userId, name)

  // Free the unique workspace binding first. The former owner retains their
  // own Whop identity and may provision a new studio on their next refresh.
  await tx
    .update(access)
    .set({ workspaceId: null, capacity: 0, product: null, expiresAt: 0, revision: owner.revision + 1 })
    .where(eq(access.userId, owner.userId))
  await tx
    .update(access)
    .set({ ...verified, workspaceId, selected: workspaceId, expiresAt, revision: person.revision + 1 })
    .where(eq(access.userId, userId))
  await tx
    .update(workspaces)
    .set({ ownerId: userId, seats: verified.capacity, seatsBought: verified.capacity, updatedAt: Date.now() })
    .where(eq(workspaces.id, workspaceId))
  await tx.update(members).set({ role: 'admin' }).where(seat(workspaceId, owner.userId))
  await tx.update(members).set({ role: 'owner' }).where(seat(workspaceId, userId))
  await tx.delete(priorities).where(priority(workspaceId, userId))
}

export async function changeTeam(userId: string, workspaceId: string, op: Operation, target: string): Promise<void> {
  const current = scope.getStore()
  if (current && (current.userId !== userId || current.workspaceId !== workspaceId))
    throw new MembershipError('Select this organization first')
  const decision = op === 'takeover' ? await verifyTakeover(userId, workspaceId) : undefined
  const change = await db.transaction(async (tx) => {
    // All team, invitation and billing writes serialize on the payer. Lock
    // both people in a stable order when changing the funding identity.
    const locked = await tx
      .select()
      .from(access)
      .where(or(eq(access.workspaceId, workspaceId), decision ? eq(access.userId, userId) : undefined))
      .orderBy(access.userId)
      .for('update')
    const owner = locked.find((row) => row.workspaceId === workspaceId)
    const [studio] = await tx
      .select({ ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
    if (!owner || owner.userId !== studio?.ownerId || owner.expiresAt <= Date.now() || !owner.capacity)
      throw new MembershipError('Organization unavailable')
    const person = locked.find((row) => row.userId === userId)
    if (!current) {
      const preference =
        person ?? (await tx.select({ selected: access.selected }).from(access).where(eq(access.userId, userId)))[0]
      if (
        !preference ||
        (preference.selected !== workspaceId &&
          (await selectedOrganization(userId, tx, preference.selected)).selected?.id !== workspaceId)
      )
        throw new MembershipError('Select this organization first')
    }
    const { seats, pending } = await roster(tx, workspaceId)
    const actor = seats.find((s) => s.id === userId)
    if (!actor?.active || !seats.some((s) => s.id === owner.userId && s.role === 'owner'))
      throw new MembershipError('Active membership required')
    const isOwner = userId === owner.userId && actor.role === 'owner'
    if (decision) {
      if (!person || isOwner || (target && target !== userId)) throw new MembershipError('Ownership offer unavailable')
      await takeover(tx, workspaceId, owner, person, actor.name, seats.length + pending.length, decision)
      await recordActivity(tx, workspaceId, userId, op, actor.name)
      return transferShared(tx, workspaceId, owner.userId, userId)
    }
    if (op === 'withdraw') {
      if (!isOwner) throw new MembershipError('Only the owner can withdraw an offer')
      const rows = await tx
        .delete(offers)
        .where(
          and(
            eq(offers.workspaceId, workspaceId),
            eq(offers.ownerId, userId),
            target ? eq(offers.userId, target) : undefined,
          ),
        )
        .returning()
      if (!rows.length) throw new MembershipError('Ownership offer unavailable')
      await recordActivity(tx, workspaceId, userId, op, '')
      return
    }
    const member = op === 'leave' ? actor : seats.find((s) => s.id === target)
    if (!member || member.id === owner.userId || member.role === 'owner')
      throw new MembershipError('Choose a non-owner team member')
    if (op === 'leave' || op === 'remove') {
      const allowed =
        op === 'leave' ? !target || target === userId : isOwner || (actor.role === 'admin' && member.role === 'member')
      if (!allowed) throw new MembershipError('Cannot remove this member')
      const result = await offboard(tx, workspaceId, member.id, owner.userId)
      await recordActivity(tx, workspaceId, userId, op, member.name)
      return result
    }
    if (!isOwner) throw new MembershipError('Only the owner can make this change')
    if (op === 'promote' || op === 'demote') {
      if (op === 'promote' ? member.role !== 'member' : member.role !== 'admin')
        throw new MembershipError('Cannot change this role')
      await tx
        .update(members)
        .set({ role: op === 'promote' ? 'admin' : 'member' })
        .where(seat(workspaceId, target))
    } else if (op === 'prioritize') {
      await tx.insert(priorities).values({ workspaceId, userId: target }).onConflictDoNothing()
    } else if (op === 'deprioritize') {
      await tx.delete(priorities).where(priority(workspaceId, target))
    } else if (op === 'offer') {
      if (!member.active) throw new MembershipError('Choose an active member')
      const offer = { workspaceId, ownerId: userId, userId: target, expiresAt: Date.now() + 7 * 86400000 }
      const sent = await tx
        .insert(offers)
        .values(offer)
        .onConflictDoUpdate({ target: offers.workspaceId, set: offer, setWhere: lte(offers.expiresAt, Date.now()) })
        .returning()
      if (!sent.length) throw new MembershipError('Withdraw the current ownership offer first')
    } else throw new MembershipError('Unknown team operation')
    await recordActivity(tx, workspaceId, userId, op, member.name)
  })
  if (change) {
    for (const { id } of change.transferred) {
      const live = store.canvasIfLoaded(id)
      if (live?.workspaceId === workspaceId && live.ownerId === change.userId) live.ownerId = change.ownerId
    }
  }
  if (op === 'leave' || op === 'remove') {
    const { hydrateFolders } = await import('../folders.ts')
    await hydrateFolders()
  }
  await syncMembership()
}
