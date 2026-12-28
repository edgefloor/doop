import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import express from 'express'
import sharp from 'sharp'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { assets, canvases, canvasMembers, workspaceMembers, workspaces } from '../server/db/schema.ts'
import { PRO_UPLOAD_BYTES } from '../shared/billing.ts'
import type { ImagePage, ImageScope } from '../shared/imagePicker.ts'
import { migratedPglite } from './support/pgliteSnapshot.ts'

const pg = await migratedPglite()
const db = drizzle(pg)
const objects = new Map<string, Buffer>()
const getObject = vi.fn(async (key: string) => objects.get(key) ?? null)
const putObject = vi.fn(async (key: string, bytes: Buffer, _mime: string) => void objects.set(key, bytes))
const user = { id: 'alice', name: 'Alice', email: 'alice@example.com' }
const getSession = vi.fn(async (): Promise<{ user: typeof user; session: object } | null> => ({ user, session: {} }))
vi.mock('../server/errorReports.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/errorReports.ts')>()),
  reportError: vi.fn(),
}))
vi.mock('../server/db/index.ts', () => ({ db }))
vi.mock('../server/storage.ts', () => ({ getObject, putObject }))
vi.mock('../server/auth.ts', () => ({ auth: { api: { getSession } } }))

const { mountCanvasAssetRoutes } = await import('../server/routes/assets.ts')
const { routeErrorAnswer, INTERNAL_ERROR } = await import('../server/http.ts')
const { requireSession } = await import('../server/middleware/session.ts')
const { requestOperation } = await import('../server/middleware/operation.ts')
const { accessWrite, forgetPeopleAccess } = await import('../server/accessReads.ts')
const { store } = await import('../server/store.ts')

const app = express()
app.set('query parser', 'extended')
app.use(requestOperation, express.json(), requireSession)
mountCanvasAssetRoutes(app)
app.use(routeErrorAnswer)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const images = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/canvases/here/images`
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await pg.close()
})

const png = await sharp({ create: { width: 1200, height: 600, channels: 4, background: '#9364ee80' } })
  .png()
  .toBuffer()

function image(id: string, canvasId: string | null, ownerId = 'alice', bytes = png, ext = 'png') {
  objects.set(`${id}.${ext}`, bytes)
  return { id, canvasId, ownerId, uploadedBy: ownerId, createdAt: 1, mime: 'image/' + ext, ext, size: bytes.length }
}

beforeEach(async () => {
  vi.resetAllMocks()
  objects.clear()
  forgetPeopleAccess()
  await pg.exec('TRUNCATE assets, canvases, canvas_members, workspace_members, workspaces CASCADE')
  const base = { ownerId: 'bob', createdAt: 1, updatedAt: 1 }
  const here = { ...base, id: 'here', name: 'Draft', workspaceId: 'studio' }
  store.canvases.set(here.id, { ...here, frames: [] })
  await db.insert(workspaces).values({ ...base, id: 'studio', name: 'Studio' })
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: 'studio', userId: 'alice', role: 'member', addedBy: 'bob', addedAt: 1 })
  await db
    .insert(canvases)
    .values([
      here,
      { ...here, id: 'team', name: 'Spring 50%_Sale' },
      { ...base, id: 'invited', name: 'Shared with Alice' },
      { ...base, id: 'private', name: 'Private' },
      { ...base, id: 'link', name: 'Link only', linkAccess: 'edit' },
    ])
  await db.insert(canvasMembers).values({ canvasId: 'invited', userId: 'alice', addedBy: 'bob', addedAt: 1 })
})

async function list(scope: ImageScope, params: Record<string, string> = {}) {
  const res = await fetch(`${images}?${new URLSearchParams({ scope, ...params })}`)
  expect(res.status).toBe(200)
  return (await res.json()) as ImagePage
}

function preview(handle: string, scope: string) {
  return fetch(`${images}/${encodeURIComponent(handle)}/preview?scope=${encodeURIComponent(scope)}`, {
    redirect: 'manual',
  })
}

function use(handle: string, scope: unknown) {
  return fetch(`${images}/${encodeURIComponent(handle)}/use`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope }),
  })
}

async function onlyHandle(scope: ImageScope) {
  const { files } = await list(scope)
  expect(files).toHaveLength(1)
  expect(files[0]!.handle).toEqual(expect.any(String))
  return files[0]!.handle
}

it('limits each scope to eligible images and exposes a public URL only on this canvas', async () => {
  await db
    .insert(assets)
    .values([
      image('local-art', 'here', 'bob'),
      image('studio-secret', 'team', 'bob'),
      image('mine-secret', 'invited'),
      image('loose-secret', null),
      image('not-mine', null, 'bob'),
      image('lost', 'private'),
      image('link-only', 'link'),
      image('gone', 'missing'),
      image('brand_upload_local', 'here'),
      image('brand_upload_private', null),
      { ...image('stylesheet', 'here'), mime: 'text/css', ext: 'css' },
    ])
  const local = { source_canvas_id: 'here', url: expect.stringMatching(/\/a\/local-art\.png$/) }
  expect((await list('canvas')).files).toMatchObject([local])
  const workspace = await list('workspace')
  expect(workspace.files).toMatchObject([{ source_canvas_id: 'team' }, local])
  expect((await list('workspace', { query: 'studio-secret' })).files).toEqual([])
  const account = await list('account')
  expect(account.files).toMatchObject([{ source_canvas_id: 'invited' }, { source_canvas_id: null }])
  for (const file of [...account.files, workspace.files[0]!]) {
    expect(file).not.toHaveProperty('url')
    expect(file).not.toHaveProperty('id')
    expect(JSON.stringify(file)).not.toMatch(/-secret|\/a\//)
  }
  expect(getObject).not.toHaveBeenCalled()
})

it('searches source names without descriptions and filters before paging', async () => {
  const matches = Array.from({ length: 21 }, (_, i) => ({ ...image('photo-' + i, 'team', 'bob'), createdAt: i }))
  await db
    .insert(assets)
    .values([
      ...matches,
      { ...image('other', 'here'), description: 'Spring 500 Sale', createdAt: 99 },
      { ...image('hidden', 'private'), description: 'Spring 50%_Sale', createdAt: 100 },
    ])
  const query = 'spring 50%_s'
  const first = await list('workspace', { query })
  expect(first.files).toHaveLength(20)
  expect(first.next_offset).toBe(20)
  expect(first.files[0]).toEqual({
    handle: expect.any(String),
    mime: 'image/png',
    size: png.length,
    source_canvas_id: 'team',
    source_canvas_name: 'Spring 50%_Sale',
    uploaded_at: new Date(20).toISOString(),
  })
  const last = await list('workspace', { query, offset: String(first.next_offset) })
  expect(last).toMatchObject({ files: [{ uploaded_at: new Date(0).toISOString() }], next_offset: null })
  expect(first.files.map((file) => file.uploaded_at)).toEqual(
    matches
      .slice(1)
      .reverse()
      .map((row) => new Date(row.createdAt).toISOString()),
  )
  expect((await list('workspace', { query: '500 SALE' })).files).toMatchObject([{ source_canvas_id: 'here' }])
})

it('requires a session and current edit access even to browse or reuse local images', async () => {
  await db.insert(assets).values(image('local', 'here'))
  const handle = await onlyHandle('canvas')
  const requests = [() => fetch(images + '?scope=canvas'), () => preview(handle, 'canvas'), () => use(handle, 'canvas')]
  for (const request of requests) {
    getSession.mockResolvedValueOnce(null)
    expect((await request()).status).toBe(401)
  }
  await accessWrite(db.update(canvases).set({ workspaceId: null, linkAccess: 'view' }).where(eq(canvases.id, 'here')))
  for (const request of requests) expect((await request()).status).toBe(403)
  expect(getObject).not.toHaveBeenCalled()
})

it('rejects malformed scopes, raw IDs and handles used outside their authorized scope', async () => {
  // Alice can read this upload through either scope, but a selection belongs to just one.
  await db.insert(assets).values([image('studio-secret', 'team'), image('brand_upload_private', null)])
  const handle = await onlyHandle('workspace')
  for (const query of [
    'scope=all',
    'scope=canvas&scope=account',
    'scope[nested]=workspace',
    'scope=workspace&offset=-1',
    'scope=workspace&query=a%00b',
  ]) {
    expect((await fetch(images + '?' + query)).status, query).toBe(400)
  }
  expect((await preview(handle, 'all')).status).toBe(400)
  expect((await use(handle, ['workspace'])).status).toBe(400)
  for (const [key, scope] of [
    [handle, 'account'],
    ['studio-secret', 'workspace'],
    ['brand_upload_private', 'account'],
  ] as const) {
    for (const res of [await preview(key, scope), await use(key, scope)]) {
      expect(res.status).toBe(404)
      expect(await res.text()).not.toMatch(/studio-secret|brand_upload_private|\/a\//)
    }
  }
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
})

it('binds a handle to its editor and destination even when both editors can access both canvases', async () => {
  await db.insert(assets).values(image('studio-secret', 'team', 'bob'))
  await accessWrite(
    db
      .insert(workspaceMembers)
      .values({ workspaceId: 'studio', userId: 'bob', role: 'member', addedBy: 'bob', addedAt: 1 }),
  )
  const [team] = await db.select().from(canvases).where(eq(canvases.id, 'team'))
  store.canvases.set('team', { ...store.canvases.get('here')!, id: 'team', name: team!.name })
  const handle = await onlyHandle('workspace')
  getSession.mockResolvedValueOnce({ user: { ...user, id: 'bob' }, session: {} })
  expect((await preview(handle, 'workspace')).status).toBe(404)
  const elsewhere = images.replace('/here/', '/team/')
  const res = await fetch(`${elsewhere}/${handle}/use`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'workspace' }),
  })
  expect(res.status).toBe(404)
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
})

it('requires workspace membership even if a direct invite still grants edit access here', async () => {
  await db.insert(canvasMembers).values({ canvasId: 'here', userId: 'alice', addedBy: 'bob', addedAt: 1 })
  await db.insert(assets).values(image('studio-secret', 'team', 'bob'))
  const handle = await onlyHandle('workspace')
  await accessWrite(db.update(workspaceMembers).set({ userId: 'charlie' }).where(eq(workspaceMembers.userId, 'alice')))
  expect((await list('canvas')).files).toEqual([])
  expect((await fetch(images + '?scope=workspace')).status).toBe(403)
  expect((await preview(handle, 'workspace')).status).toBe(403)
  expect((await use(handle, 'workspace')).status).toBe(403)
  expect(getObject).not.toHaveBeenCalled()
})

const revokeSource = () =>
  accessWrite(db.update(canvasMembers).set({ role: 'view' }).where(eq(canvasMembers.canvasId, 'invited')))

it('rechecks source permissions after selection and before touching storage', async () => {
  await db.insert(assets).values(image('revoked', 'invited'))
  const handle = await onlyHandle('account')
  await revokeSource()
  expect((await list('account')).files).toEqual([])
  for (const res of [await preview(handle, 'account'), await use(handle, 'account')]) {
    expect(res.status).toBe(404)
  }
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
})

it.each([
  ['preview', preview],
  ['use', use],
] as const)('rechecks access during a slow %s read', async (_, request) => {
  await db.insert(assets).values(image('revoked', 'invited'))
  const handle = await onlyHandle('account')
  getObject.mockImplementationOnce(async () => {
    await revokeSource()
    return png
  })
  expect((await request(handle, 'account')).status).toBe(404)
  expect(getObject).toHaveBeenCalledOnce()
  expect(putObject).not.toHaveBeenCalled()
})

it('serves a private thumbnail with alpha and no source URL or redirect', async () => {
  await db.insert(assets).values(image('studio-secret', 'team', 'bob'))
  const res = await preview(await onlyHandle('workspace'), 'workspace')
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('no-store')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('content-type')).toMatch(/^image\/(webp|png)/)
  expect(JSON.stringify([...res.headers])).not.toContain('studio-secret')
  const { info, data } = await sharp(Buffer.from(await res.arrayBuffer()))
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: 640, height: 320, channels: 4 })
  expect(data[3]).toBe(128)
  expect(putObject).not.toHaveBeenCalled()
})

it('applies EXIF orientation before returning a bounded thumbnail', async () => {
  const jpeg = await sharp(png).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  await db.insert(assets).values({ ...image('rotated', 'invited', 'alice', jpeg, 'jpg'), mime: 'image/jpeg' })
  const res = await preview(await onlyHandle('account'), 'account')
  expect(res.status).toBe(200)
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  expect(meta).toMatchObject({ width: 320, height: 640 })
  expect(meta.exif).toBeUndefined()
})

it('rasterizes SVG previews instead of serving active content', async () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>alert(1)</script><circle r="10"/></svg>',
  )
  await db.insert(assets).values({ ...image('logo', 'invited', 'alice', svg, 'svg'), mime: 'image/svg+xml' })
  const res = await preview(await onlyHandle('account'), 'account')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toMatch(/^image\/(webp|png|jpeg)/)
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  expect(meta.format).not.toBe('svg')
})

it('copies the original into the destination once and reuses the local URL without further storage calls', async () => {
  await db.insert(assets).values(image('studio-secret', 'team', 'bob'))
  const res = await use(await onlyHandle('workspace'), 'workspace')
  expect(res.status).toBe(200)
  const rows = await db.select().from(assets).where(eq(assets.canvasId, 'here'))
  expect(rows).toMatchObject([{ ownerId: 'alice', uploadedBy: 'Alice', mime: 'image/png', size: png.length }])
  const copy = rows[0]!
  expect(copy.id).not.toBe('studio-secret')
  const [local] = (await list('canvas')).files
  expect(local!.url).toContain('/a/' + copy.id + '.png')
  expect(await res.json()).toEqual({ url: local!.url })
  expect(await (await use(local!.handle, 'canvas')).json()).toEqual({ url: local!.url })
  expect(getObject).toHaveBeenCalledExactlyOnceWith('studio-secret.png')
  expect(putObject).toHaveBeenCalledExactlyOnceWith(copy.id + '.png', png, 'image/png')
})

it('enforces the destination upload cap before downloading an oversized source', async () => {
  await db.insert(assets).values({ ...image('too-large', 'team', 'bob'), size: PRO_UPLOAD_BYTES + 1 })
  const res = await use(await onlyHandle('workspace'), 'workspace')
  expect(res.status).toBe(413)
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
})

it('rejects mismatched bytes without sharing or copying them', async () => {
  await db.insert(assets).values(image('invalid', 'invited', 'alice', Buffer.from('<html>Not an image</html>')))
  const handle = await onlyHandle('account')
  expect((await preview(handle, 'account')).status).toBe(422)
  expect((await use(handle, 'account')).status).toBe(422)
  expect(putObject).not.toHaveBeenCalled()
})

it('keeps object storage failures and source keys out of preview and copy errors', async () => {
  await db.insert(assets).values(image('studio-secret', 'team', 'bob'))
  const handle = await onlyHandle('workspace')
  getObject.mockRejectedValue(new Error('bucket-internal/studio-secret.png'))
  for (const res of [await preview(handle, 'workspace'), await use(handle, 'workspace')]) {
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: INTERNAL_ERROR })
  }
  expect(putObject).not.toHaveBeenCalled()
})
