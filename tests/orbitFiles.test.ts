import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migratedPglite } from './support/pgliteSnapshot.ts'
import {
  assets,
  canvases,
  canvasMembers,
  folders,
  workspaces,
  workspaceMembers,
  whopAccess,
} from '../server/db/schema.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'

const pg = await migratedPglite()
const db = drizzle(pg)
const getObject = vi.fn(async (key: string) =>
  key.endsWith('.svg') ? Buffer.from('<svg></svg>') : Buffer.from('a'.repeat(8192) + 'b'),
)
const putObject = vi.fn()
vi.mock('../server/db/index.ts', () => ({ db }))
vi.mock('../server/storage.ts', () => ({ getObject, putObject }))
const { listFiles, readFile, copyImageToCanvas } = await import('../server/canvasFiles.ts')
const { scope } = await import('../server/tondo/membership.ts')

afterAll(() => pg.close())
const here = { canvasId: 'here', userId: 'alice' }
const account = { ...here, scope: 'account' as const }
const workspace = { ...here, scope: 'workspace' as const }
const file = (id: string, canvasId: string | null, ownerId = 'alice', createdAt = 30) => ({
  id,
  canvasId,
  ownerId,
  uploadedBy: 'Owner',
  createdAt,
  size: 8193,
  ext: 'css',
  mime: 'text/css',
})
const canvas = (id: string, ownerId: string, workspaceId?: string) => ({
  id,
  name: id,
  ownerId,
  workspaceId,
  createdAt: 1,
  updatedAt: 1,
})
const ids = async (access: Parameters<typeof listFiles>[0]) => (await listFiles(access)).files.map((f) => f.id).sort()

beforeEach(async () => {
  vi.clearAllMocks()
  await pg.exec(
    'TRUNCATE assets, canvases, canvas_members, folders, workspace_members, workspaces, whop_access CASCADE',
  )
  await db
    .insert(workspaces)
    .values(['studio', 'second'].map((id) => ({ id, name: id, ownerId: 'bob', createdAt: 1, updatedAt: 1 })))
  await db.insert(workspaceMembers).values(
    ['studio', 'second'].map((workspaceId) => ({
      workspaceId,
      userId: 'alice',
      role: 'member',
      addedBy: 'bob',
      addedAt: 1,
    })),
  )
  await db.insert(folders).values({
    id: 'limited',
    name: 'Read only',
    access: 'view',
    workspaceId: 'studio',
    createdBy: 'bob',
    createdAt: 1,
    updatedAt: 1,
  })
  await db
    .insert(canvases)
    .values([
      canvas('here', 'alice', 'studio'),
      canvas('team', 'bob', 'studio'),
      { ...canvas('restricted', 'alice', 'studio'), folderId: 'limited', linkAccess: 'edit' },
      canvas('other-team', 'alice', 'second'),
      canvas('personal', 'alice'),
      canvas('inaccessible', 'bob'),
      canvas('invited', 'bob'),
    ])
  await db.insert(canvasMembers).values({ canvasId: 'invited', userId: 'alice', addedBy: 'bob', addedAt: 1 })
})

it('lists and reads only the current canvas uploads by default, with bounded pages and chunks', async () => {
  await db
    .insert(assets)
    .values([
      file('foreign', 'other'),
      file('private', null),
      file('brand_upload_private', 'here'),
      ...Array.from({ length: 21 }, (_, i) => file('f' + i, 'here', 'bob', i)),
    ])
  const { files, next_offset } = await listFiles(here)
  expect(files).toHaveLength(20)
  expect(files[0]).toMatchObject({
    id: 'f20',
    uploaded_at: new Date(20).toISOString(),
    url: expect.stringMatching(/\/a\/f20\.css$/),
  })
  expect(next_offset).toBe(20)
  expect(await listFiles(here, 20)).toMatchObject({ files: [{ id: 'f0' }], next_offset: null })
  for (const id of ['foreign', 'private', 'brand_upload_private', '../f20', 'unknown'])
    await expect(readFile(here, id)).rejects.toThrow('File not found')
  expect(getObject).not.toHaveBeenCalled()
  expect(await readFile(here, 'f20')).toMatchObject({ encoding: 'utf8', next_offset: 8192 })
  expect(await readFile(here, 'f20', 8192)).toEqual({ encoding: 'utf8', data: 'b', next_offset: null })
  expect(getObject).toHaveBeenCalledWith('f20.css')
})

it('lists only the requester’s uploads with current access and filters before pagination', async () => {
  await db
    .insert(assets)
    .values([
      file('mine', null),
      file('mine-personal', 'personal'),
      file('mine-invited', 'invited'),
      file('mine-team', 'team'),
      file('mine-second', 'other-team'),
      file('brand_upload_private', null),
      file('restricted', 'restricted'),
      file('lost', 'inaccessible'),
      file('deleted', 'missing'),
      file('someone-else', 'personal', 'bob'),
      file('their-personal', null, 'bob'),
      ...Array.from({ length: 24 }, (_, i) => file('unrelated' + i, 'here', 'bob', 100 + i)),
    ])
  expect(await ids(account)).toEqual(['mine', 'mine-invited', 'mine-personal', 'mine-second', 'mine-team'])
  for (const id of ['someone-else', 'their-personal', 'brand_upload_private', 'lost', 'restricted', 'deleted'])
    await expect(readFile(account, id)).rejects.toThrow('File not found')
  expect(getObject).not.toHaveBeenCalled()
  expect((await readFile(account, 'mine', 8192)).data).toBe('b')
  await db.delete(canvasMembers).where(eq(canvasMembers.canvasId, 'invited'))
  await expect(readFile(account, 'mine-invited')).rejects.toThrow('File not found')
  expect(getObject).toHaveBeenCalledTimes(1)
})

it('limits workspace reads to editable sources in the current workspace and checks membership again on each call', async () => {
  await db
    .insert(assets)
    .values([
      file('mine', null),
      file('from-team', 'team', 'bob'),
      file('other', 'other-team'),
      file('private', 'restricted'),
      file('brand_upload_hidden', 'team'),
    ])
  expect(await ids(workspace)).toEqual(['from-team'])
  await expect(readFile(workspace, 'from-team')).resolves.toMatchObject({ next_offset: 8192 })
  for (const id of ['mine', 'other', 'private', 'brand_upload_hidden'])
    await expect(readFile(workspace, id)).rejects.toThrow('File not found')
  await expect(listFiles({ ...workspace, canvasId: 'personal' })).rejects.toThrow('Workspace file access')
  await db.insert(canvasMembers).values({ canvasId: 'here', userId: 'alice', addedBy: 'bob', addedAt: 1 })
  await db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, 'studio'))
  await expect(readFile(workspace, 'from-team', 8192)).rejects.toThrow('Workspace file access')
  expect(getObject).toHaveBeenCalledTimes(1)
})

it('never falls back to the canvas owner for a missing requester', async () => {
  for (const scope of ['account', 'workspace'] as const) {
    const access = { canvasId: 'here', scope }
    await expect(listFiles(access)).rejects.toThrow('signed-in requester')
    await expect(readFile(access, 'mine')).rejects.toThrow('signed-in requester')
    await expect(copyImageToCanvas(access, 'mine', 'Orbit')).rejects.toThrow('signed-in requester')
  }
  expect(getObject).not.toHaveBeenCalled()
})

it('copies a chosen image under a new canvas-owned URL only after checking its source', async () => {
  const svg = { ext: 'svg', mime: 'image/svg+xml', size: 11 }
  await db
    .insert(assets)
    .values([
      { ...file('art', 'team', 'bob'), ...svg },
      { ...file('brand_upload_secret', null), ...svg },
      file('css', 'team'),
    ])
  const listed = await listFiles(workspace)
  expect(listed.files.find((f) => f.id === 'art')).not.toHaveProperty('url')
  await expect(copyImageToCanvas(account, 'art', 'Orbit')).rejects.toThrow('File not found')
  await expect(copyImageToCanvas(account, 'brand_upload_secret', 'Orbit')).rejects.toThrow('File not found')
  await expect(copyImageToCanvas(workspace, 'css', 'Orbit')).rejects.toThrow('Select an image')
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
  const copy = await copyImageToCanvas(workspace, 'art', 'Orbit')
  expect(copy.id).not.toBe('art')
  expect(copy.url.endsWith('/a/' + copy.id + '.svg')).toBe(true)
  expect(putObject).toHaveBeenCalledWith(copy.id + '.svg', Buffer.from('<svg></svg>'), 'image/svg+xml')
  expect(await db.select().from(assets).where(eq(assets.id, copy.id))).toMatchObject([
    { canvasId: 'here', ownerId: 'alice', uploadedBy: 'Orbit' },
  ])
  expect(await ids(here)).toEqual([copy.id])
  expect(await copyImageToCanvas(account, copy.id, 'Orbit')).toEqual(copy)
  expect(putObject).toHaveBeenCalledTimes(1)
})

it('keeps hosted account access inside the current organization even for members of both', async () => {
  await db.insert(whopAccess).values(
    ['studio', 'second'].map((workspaceId) => ({
      workspaceId,
      userId: 'owner-' + workspaceId,
      subject: workspaceId,
      capacity: 4,
      expiresAt: Date.now() + 60000,
    })),
  )
  await db.insert(assets).values([file('current', 'here'), file('foreign', 'other-team'), file('unbound', null)])
  stubEnv('TONDO_HOSTED', 'true')
  try {
    expect(await ids(account)).toEqual(['current'])
    await expect(readFile(account, 'foreign')).rejects.toThrow('File not found')
    await expect(scope.run({ userId: 'alice', workspaceId: 'second' }, () => listFiles(account))).rejects.toThrow(
      'Canvas editor access',
    )
    expect(getObject).not.toHaveBeenCalled()
  } finally {
    unstubAllEnvs()
  }
})

it('checks the source again if access changes while the image is loading', async () => {
  await db.insert(assets).values({ ...file('logo', 'invited'), ext: 'svg', mime: 'image/svg+xml', size: 11 })
  getObject.mockImplementationOnce(async () => {
    await db.delete(canvasMembers).where(eq(canvasMembers.canvasId, 'invited'))
    return Buffer.from('<svg></svg>')
  })
  await expect(copyImageToCanvas(account, 'logo', 'Orbit')).rejects.toThrow('File not found')
  expect(putObject).not.toHaveBeenCalled()
})
