import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { account, user } from '../server/db/auth-schema.ts'
import { db } from '../server/db/index.ts'
import {
  canvases,
  whopAccess as access,
  whopConnections as bindings,
  whopInvitations as invites,
  whopShared,
  workspaceMembers as members,
  workspaces,
} from '../server/db/schema.ts'
import { ownershipOffers, seatPriorities, teamActivity } from '../server/db/teams.ts'
import { recheckOpenAccess } from '../server/realtime/access.ts'
import { invalidate, MembershipError, organizations, refresh, roster, scope } from '../server/tondo/membership.ts'
import { changeTeam } from '../server/tondo/team.ts'
import { checkProducts } from '../server/tondo/whop.ts'

vi.mock('../server/db/index.ts', async () => {
  const { migratedPglite } = await import('./support/pgliteSnapshot.ts')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(await migratedPglite(), { schema }) }
})
vi.mock('../server/tondo/whop.ts', () => ({ checkProducts: vi.fn() }))
vi.mock('../server/workspaces.ts', () => ({ hydrateWorkspaces: vi.fn() }))
vi.mock('../server/folders.ts', () => ({ hydrateFolders: vi.fn() }))
vi.mock('../server/accessReads.ts', () => ({ forgetPeopleAccess: vi.fn() }))
vi.mock('../server/realtime/access.ts', () => ({ recheckOpenAccess: vi.fn() }))
const live = vi.hoisted(() => ({ workspaceId: 'studio', ownerId: 'Bob' }))
vi.mock('../server/store.ts', () => ({
  store: { canvasIfLoaded: (id: string) => (id === 'public' ? live : undefined) },
}))

const workspaceId = 'studio'
const act = (actor: string, op: Parameters<typeof changeTeam>[2], target = '') =>
  changeTeam(actor, workspaceId, op, target)
const payer = async (id: string) => (await db.select().from(access).where(eq(access.userId, id)))[0]!
const plan = (capacity: number) => ({ product: capacity ? 'prod_team' : null, capacity })
const changePlan = async (capacity: number) => {
  vi.mocked(checkProducts).mockResolvedValueOnce(plan(capacity))
  await refresh('Owner', true)
}
const canvas = (id: string, workspaceId = 'studio') => ({
  id,
  workspaceId,
  name: 'Design',
  ownerId: 'Bob',
  createdAt: 1,
  updatedAt: 1,
})

beforeEach(async () => {
  vi.resetAllMocks()
  live.ownerId = 'Bob'
  for (const table of [
    teamActivity,
    seatPriorities,
    ownershipOffers,
    bindings,
    whopShared,
    canvases,
    invites,
    members,
    workspaces,
    access,
    account,
    user,
  ])
    await db.delete(table)
  const ids = ['Ada', 'Bob', 'Cara', 'Owner']
  await db.insert(user).values(ids.map((id) => ({ id, name: id, email: id + '@test.dev' })))
  await db.insert(account).values(ids.map((id) => ({ id, userId: id, providerId: 'whop', accountId: 'user_' + id })))
  await db.insert(workspaces).values({ id: workspaceId, name: 'Studio', ownerId: 'Owner', createdAt: 1, updatedAt: 1 })
  await db.insert(members).values(
    ids.map((userId, addedAt) => ({
      workspaceId,
      userId,
      addedAt,
      addedBy: 'Owner',
      role: userId === 'Owner' ? 'owner' : 'member',
    })),
  )
  await db.insert(access).values(
    ids.map((userId) => ({
      userId,
      subject: 'user_' + userId,
      selected: workspaceId,
      expiresAt: Date.now() + 60_000,
      ...(userId === 'Owner' ? { workspaceId, ...plan(7) } : {}),
    })),
  )
})

it('limits role changes and priority to the scoped owner and admin removals to ordinary members', async () => {
  await expect(
    scope.run({ userId: 'Owner', workspaceId: 'other' }, () => act('Owner', 'remove', 'Bob')),
  ).rejects.toThrow(MembershipError)
  await act('Owner', 'promote', 'Ada')
  await act('Owner', 'promote', 'Cara')
  for (const op of ['demote', 'prioritize', 'offer', 'remove'] as const)
    await expect(act('Ada', op, 'Cara')).rejects.toThrow(MembershipError)
  await expect(act('Bob', 'leave', 'Cara')).rejects.toThrow(MembershipError)
  await expect(act('Owner', 'leave')).rejects.toThrow(MembershipError)
  await expect(act('Ada', 'remove', 'Owner')).rejects.toThrow(MembershipError)
  await act('Owner', 'demote', 'Cara')
  await act('Ada', 'remove', 'Cara')
  expect(await organizations('Cara')).toEqual([])
  await act('Ada', 'leave', 'Ada')
  expect(await organizations('Ada')).toEqual([])
})

it('transfers only explicitly shared team work and clears only this team’s connections and offers', async () => {
  await db.insert(canvases).values([canvas('public'), canvas('private'), canvas('other', 'elsewhere')])
  await db.insert(whopShared).values([
    { canvasId: 'public', workspaceId },
    { canvasId: 'other', workspaceId: 'elsewhere' },
  ])
  await db.insert(bindings).values([
    { userId: 'Bob', workspaceId, credential: 'secret' },
    { userId: 'Bob', workspaceId: 'elsewhere', credential: 'keep' },
  ])
  await act('Owner', 'prioritize', 'Bob')
  await act('Owner', 'offer', 'Bob')
  await act('Owner', 'remove', 'Bob')
  expect(await db.select({ id: canvases.id, owner: canvases.ownerId }).from(canvases).orderBy(canvases.id)).toEqual([
    { id: 'other', owner: 'Bob' },
    { id: 'private', owner: 'Bob' },
    { id: 'public', owner: 'Owner' },
  ])
  expect(live.ownerId).toBe('Owner')
  expect(await db.select().from(bindings)).toMatchObject([{ credential: 'keep' }])
  expect(await db.select().from(ownershipOffers)).toEqual([])
  expect(await db.select().from(seatPriorities)).toEqual([])
  expect(JSON.stringify(await db.select().from(teamActivity))).not.toContain('secret')
  expect(recheckOpenAccess).toHaveBeenCalledTimes(3)
})

it('retains the oldest reservations that fit, prioritizes suspended seats and restores assignments on renewal', async () => {
  await db.insert(invites).values(
    ['old', 'middle', 'new'].map((id, i) => ({
      id,
      subject: 'user_' + id,
      workspaceId,
      expiresAt: Date.now() + 60_000 + i,
    })),
  )
  await changePlan(5)
  expect((await roster(db, workspaceId)).pending).toMatchObject([{ id: 'old' }])
  await act('Owner', 'promote', 'Ada')
  await changePlan(2)
  expect(await organizations('Ada')).toHaveLength(1)
  await act('Owner', 'prioritize', 'Cara')
  const { seats, pending } = await roster(db, workspaceId)
  expect(pending).toEqual([])
  expect(seats.filter((s) => s.active).map((s) => s.id)).toEqual(['Cara', 'Owner'])
  expect(seats.find((s) => s.id === 'Cara')?.priority).toBe(true)
  expect(await organizations('Ada')).toEqual([])
  await expect(act('Ada', 'remove', 'Bob')).rejects.toThrow(MembershipError)
  await act('Owner', 'deprioritize', 'Cara')
  expect(await organizations('Ada')).toHaveLength(1)
  await changePlan(0)
  expect(await organizations('Owner')).toEqual([])
  await changePlan(4)
  expect((await roster(db, workspaceId)).seats.filter((s) => s.active)).toHaveLength(4)
})

it('requires a current offer to this recipient, a live independent plan and capacity including pending seats', async () => {
  await act('Owner', 'offer', 'Bob')
  await expect(act('Owner', 'offer', 'Cara')).rejects.toThrow(MembershipError)
  await expect(act('Cara', 'takeover', 'Bob')).rejects.toThrow(MembershipError)
  await act('Owner', 'withdraw', 'Bob')
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  await act('Owner', 'offer', 'Bob')
  await db.update(ownershipOffers).set({ expiresAt: 1 })
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  expect(checkProducts).not.toHaveBeenCalled()
  await act('Owner', 'offer', 'Bob')
  await db.insert(invites).values({ workspaceId, id: 'token', subject: 'user_Dan', expiresAt: Date.now() + 60_000 })
  vi.mocked(checkProducts)
    .mockRejectedValueOnce(new Error('outage'))
    .mockResolvedValueOnce(plan(4))
    .mockResolvedValueOnce(plan(5))
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  expect((await payer('Owner')).workspaceId).toBe(workspaceId)
  await act('Bob', 'takeover', 'Bob')
  expect(checkProducts).toHaveBeenLastCalledWith('user_Bob')
  expect(await payer('Bob')).toMatchObject({ workspaceId, capacity: 5, subject: 'user_Bob' })
  expect(await payer('Owner')).toMatchObject({ workspaceId: null, capacity: 0, subject: 'user_Owner' })
  expect(await organizations('Owner')).toMatchObject([{ role: 'admin' }])
  expect(await organizations('Bob')).toMatchObject([{ role: 'owner' }])
  expect(await db.select().from(ownershipOffers)).toEqual([])
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  await changePlan(2)
  expect((await payer('Owner')).workspaceId).not.toBe(workspaceId)
  expect(await payer('Bob')).toMatchObject({ workspaceId, capacity: 5 })
})

it('rejects a decision invalidated during the Whop lookup', async () => {
  await act('Owner', 'offer', 'Bob')
  vi.mocked(checkProducts).mockImplementationOnce(async (subject) => {
    await invalidate('event', subject)
    return plan(7)
  })
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  expect((await payer('Owner')).workspaceId).toBe(workspaceId)
})

it('only retires an untouched auto-provisioned studio and preserves a populated one', async () => {
  vi.mocked(checkProducts).mockResolvedValue(plan(5))
  await refresh('Bob', true)
  const other = (await payer('Bob')).workspaceId!
  await db.insert(canvases).values(canvas('mine', other))
  await act('Owner', 'offer', 'Bob')
  await expect(act('Bob', 'takeover')).rejects.toThrow(MembershipError)
  expect((await payer('Bob')).workspaceId).toBe(other)
  expect(await db.select().from(canvases)).toMatchObject([{ id: 'mine', ownerId: 'Bob', workspaceId: other }])
  await db.delete(canvases)
  await act('Bob', 'takeover')
  expect(await db.select().from(workspaces)).toMatchObject([{ id: workspaceId, ownerId: 'Bob' }])
  expect(await organizations('Bob')).toHaveLength(1)
})

it('rejects confirmation if the recipient switches organizations during verification', async () => {
  vi.mocked(checkProducts).mockResolvedValueOnce(plan(5))
  await refresh('Bob', true)
  const other = (await payer('Bob')).workspaceId!
  await act('Owner', 'offer', 'Bob')
  vi.mocked(checkProducts).mockImplementationOnce(async () => {
    await db.update(access).set({ selected: other }).where(eq(access.userId, 'Bob'))
    return plan(5)
  })
  await expect(act('Bob', 'takeover', 'Bob')).rejects.toThrow(MembershipError)
  expect((await payer('Owner')).workspaceId).toBe(workspaceId)
  expect((await payer('Bob')).workspaceId).toBe(other)
})

it('checks continued eligibility and consumes the offer once across competing confirmations', async () => {
  await act('Owner', 'offer', 'Bob')
  await changePlan(2)
  await expect(act('Bob', 'takeover', 'Bob')).rejects.toThrow(MembershipError)
  await changePlan(4)
  vi.mocked(checkProducts).mockResolvedValue(plan(4))
  const results = await Promise.allSettled([act('Bob', 'takeover', 'Bob'), act('Bob', 'takeover', 'Bob')])
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(await db.select().from(teamActivity).where(eq(teamActivity.action, 'takeover'))).toHaveLength(1)
  expect(await db.select().from(access).where(eq(access.workspaceId, workspaceId))).toMatchObject([{ userId: 'Bob' }])
})
