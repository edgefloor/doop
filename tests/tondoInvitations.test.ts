import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { account, user } from '../server/db/auth-schema.ts'
import { db } from '../server/db/index.ts'
import {
  whopAccess as access,
  whopInvitations as invites,
  workspaceMembers as members,
  workspaces,
} from '../server/db/schema.ts'
import { teamActivity } from '../server/db/teams.ts'
import { changeInvitation, invitationsFor } from '../server/tondo/invitations.ts'
import { membership, MembershipError, roster, syncMembership } from '../server/tondo/membership.ts'
import { checkProducts } from '../server/tondo/whop.ts'

vi.mock('../server/db/index.ts', async () => {
  const { migratedPglite } = await import('./support/pgliteSnapshot.ts')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(await migratedPglite(), { schema }) }
})
vi.mock('../server/tondo/whop.ts', () => ({ checkProducts: vi.fn() }))
vi.mock(import('../server/tondo/membership.ts'), async (original) => ({
  ...(await original()),
  syncMembership: vi.fn(),
}))

const workspaceId = 'studio'
const invite = (target = '', actor = 'owner') => changeInvitation(actor, workspaceId, 'invite', target)
const accept = (userId: string, token: string) => changeInvitation(userId, workspaceId, 'accept', token)
const pending = async () => (await roster(db, workspaceId)).pending

beforeEach(async () => {
  vi.clearAllMocks()
  for (const table of [teamActivity, invites, members, access, workspaces, account, user]) await db.delete(table)
  const ids = ['owner', 'Ada', 'Bob']
  await db.insert(user).values(ids.map((id) => ({ id, name: id, email: id + '@test.dev' })))
  await db.insert(account).values(ids.map((id) => ({ id, userId: id, providerId: 'whop', accountId: 'user_' + id })))
  await db.insert(workspaces).values({ id: workspaceId, name: 'Studio', ownerId: 'owner', createdAt: 1, updatedAt: 1 })
  await db.insert(members).values({ workspaceId, userId: 'owner', role: 'owner', addedBy: 'owner', addedAt: 1 })
  await db.insert(access).values(
    ids.map((userId) => ({
      userId,
      subject: 'user_' + userId,
      expiresAt: Date.now() + 60_000,
      ...(userId === 'owner' ? { workspaceId, capacity: 3 } : {}),
    })),
  )
})

it('only previews a link for its holder, then grants a single sponsored seat without a personal plan', async () => {
  const start = Date.now()
  await invite()
  const { id, expiresAt, subject } = (await pending())[0]!
  expect(id).toMatch(/^[\w-]{32}$/)
  expect(subject).toBe('link_' + id)
  expect(expiresAt).toBeGreaterThanOrEqual(start + 7 * 86400000)
  expect(expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86400000)
  expect(await invitationsFor('Ada')).toEqual([])
  expect(await invitationsFor('Ada', id + 'x')).toEqual([])
  expect(await invitationsFor('owner', id)).toEqual([])
  expect(await invitationsFor('Ada', id)).toEqual([{ id, workspaceId, name: 'Studio', expiresAt }])
  expect((await membership('Ada')).selected).toBeUndefined()
  await expect(accept('owner', id)).rejects.toThrow(MembershipError)
  await db.update(access).set({ expiresAt: 0 }).where(eq(access.userId, 'owner'))
  vi.mocked(checkProducts).mockResolvedValueOnce({ product: 'prod_team', capacity: 3 })
  await accept('Ada', id)
  expect(checkProducts).toHaveBeenCalledWith('user_owner')
  expect(syncMembership).toHaveBeenCalledTimes(1)
  expect((await membership('Ada')).selected).toMatchObject({ id: workspaceId, role: 'member' })
  expect(await invitationsFor('Bob', id)).toEqual([])
  await expect(accept('Bob', id)).rejects.toThrow(MembershipError)
  const log = await db.select().from(teamActivity)
  expect(log.map((entry) => entry.action).sort()).toEqual(['invited', 'joined'])
  expect(JSON.stringify(log)).not.toContain(id)
})

it('retains the invitation but grants no access while a stale sponsor cannot be verified', async () => {
  await invite('user_Ada')
  const { id } = (await pending())[0]!
  await db.update(access).set({ expiresAt: 0 }).where(eq(access.userId, 'owner'))
  vi.mocked(checkProducts).mockRejectedValueOnce(new Error('Whop unavailable'))
  await expect(accept('Ada', id)).rejects.toThrow('Please try again')
  expect((await membership('Ada')).orgs).toEqual([])
  expect(await invitationsFor('Ada')).toMatchObject([{ id, workspaceId }])
  vi.mocked(checkProducts).mockResolvedValueOnce({ product: 'prod_team', capacity: 3 })
  await accept('Ada', id)
  expect((await membership('Ada')).selected?.id).toBe(workspaceId)
})

it('keeps Whop ID reservations private even when the link is forwarded', async () => {
  await expect(invite('link_fake')).rejects.toThrow(MembershipError)
  await expect(invite('user_owner')).rejects.toThrow(MembershipError)
  await invite('user_Ada')
  await expect(invite('user_Ada')).rejects.toThrow(MembershipError)
  const { id } = (await pending())[0]!
  expect(await invitationsFor('Bob', id)).toEqual([])
  await expect(accept('Bob', id)).rejects.toThrow(MembershipError)
  expect(await invitationsFor('Ada')).toMatchObject([{ id, workspaceId }])
  await db.delete(account).where(eq(account.userId, 'Ada'))
  expect(await invitationsFor('Ada', id)).toEqual([])
  await expect(accept('Ada', id)).rejects.toThrow(MembershipError)
})

it('serializes competing claims and counts each pending link against the bundle', async () => {
  await invite()
  await invite()
  await expect(invite()).rejects.toThrow('No seats available')
  const { id } = (await pending())[0]!
  const claims = await Promise.allSettled([accept('Ada', id), accept('Bob', id)])
  expect(claims.map((claim) => claim.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(await pending()).toHaveLength(1)
  await expect(invite()).rejects.toThrow('No seats available')
})

it('supports revocation by active admins and denies suspended admins and ordinary members', async () => {
  await db.insert(members).values({ workspaceId, userId: 'Ada', role: 'admin', addedBy: 'owner', addedAt: 2 })
  await invite('', 'Ada')
  const { id } = (await pending())[0]!
  const cancel = () => changeInvitation('Ada', workspaceId, 'cancel', id)
  await db.update(access).set({ capacity: 1 }).where(eq(access.userId, 'owner'))
  await expect(cancel()).rejects.toThrow(MembershipError)
  await expect(accept('Bob', id)).rejects.toThrow(MembershipError)
  await db.update(access).set({ capacity: 3 }).where(eq(access.userId, 'owner'))
  await db.update(members).set({ role: 'member' }).where(eq(members.userId, 'Ada'))
  await expect(cancel()).rejects.toThrow(MembershipError)
  await db.update(members).set({ role: 'admin' }).where(eq(members.userId, 'Ada'))
  await cancel()
  await expect(accept('Bob', id)).rejects.toThrow(MembershipError)
  expect(await db.select().from(teamActivity).where(eq(teamActivity.action, 'revoked'))).toMatchObject([
    { actorId: 'Ada', detail: 'Invite link' },
  ])
})

it('expires personal reservations and releases a duplicate reservation on joining by link', async () => {
  await invite('user_Ada')
  const expired = (await pending())[0]!
  await db.update(invites).set({ expiresAt: Date.now() }).where(eq(invites.id, expired.id))
  expect(await invitationsFor('Ada')).toEqual([])
  await expect(accept('Ada', expired.id)).rejects.toThrow(MembershipError)
  await invite('user_Ada')
  await invite()
  const link = (await pending()).find((row) => row.subject.startsWith('link_'))!
  expect(await invitationsFor('Ada', link.id)).toHaveLength(2)
  await accept('Ada', link.id)
  expect(await pending()).toEqual([])
})
