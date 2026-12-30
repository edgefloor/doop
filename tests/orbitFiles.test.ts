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
import { PRO_UPLOAD_BYTES } from '../shared/billing.ts'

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

it('matches literal case-insensitive substrings of the description, ID, MIME type and extension', async () => {
  const description = "Artist's 50%_off\\draft"
  await db.insert(assets).values([
    { ...file('poster', 'here'), description },
    { ...file('prefix-Stamp-final', 'here'), mime: 'image/jpeg', ext: 'jpg' },
    { ...file('decoy', 'here'), description: 'Artists 500Xoffdraft' },
  ])
  for (const query of ["  IST'S  ", '%', '_', '\\']) expect(await ids({ ...here, query }), query).toEqual(['poster'])
  for (const query of ['stAMp', 'GE/JP', 'PG'])
    expect(await ids({ ...here, query }), query).toEqual(['prefix-Stamp-final'])
  expect(await ids({ ...here, query: 'Owner' })).toEqual([])
  expect(getObject).not.toHaveBeenCalled()
})

it('combines MIME-based kinds with search and inclusive UTC start and exclusive end times', async () => {
  const start = Date.parse('2026-03-01T00:00:00Z')
  const end = Date.parse('2026-03-02T00:00:00Z')
  const image = (id: string, time: number) => ({
    ...file(id, 'here', 'alice', time),
    mime: 'image/svg+xml',
    ext: 'svg',
  })
  await db
    .insert(assets)
    .values([
      image('logo-early', start - 1),
      image('logo-start', start),
      image('logo-last', end - 1),
      image('logo-end', end),
      image('banner', start),
      { ...file('logo-type', 'here', 'alice', start), mime: 'font/woff2', ext: 'woff2' },
      file('logo-style', 'here', 'alice', start),
      { ...file('logo-mislabeled', 'here', 'alice', start), mime: 'text/plain', ext: 'png' },
    ])
  const day = { ...here, query: 'logo', uploaded_from: '2026-03-01', uploaded_before: '2026-03-02' }
  expect(await ids({ ...day, kind: 'image' })).toEqual(['logo-last', 'logo-start'])
  expect(await ids({ ...day, kind: 'font' })).toEqual(['logo-type'])
  expect(await ids({ ...day, kind: 'stylesheet' })).toEqual(['logo-style'])
  expect(await ids({ ...here, uploaded_before: '2026-03-01T02:00:00+02:00' })).toEqual(['logo-early'])
  expect(await ids({ ...here, uploaded_from: '2026-03-01T19:00:00-05:00' })).toEqual(['logo-end'])
})

it('rejects empty and reversed upload intervals after accounting for time zones', async () => {
  const uploaded_from = '2026-03-01T19:00:00-05:00'
  for (const uploaded_before of ['2026-03-02', '2026-03-01T23:59:59Z']) {
    await expect(listFiles({ ...here, uploaded_from, uploaded_before })).rejects.toThrow('uploaded_from')
  }
})

it('keeps matching uploads inside each scope and returns URLs only for the current canvas', async () => {
  await db
    .insert(assets)
    .values([
      file('mark-local', 'here'),
      file('mark-team', 'team', 'bob'),
      file('mark-other', 'other-team'),
      file('mark-unbound', null),
      file('mark-hidden', 'restricted'),
      file('mark-lost', 'inaccessible'),
      file('brand_upload_mark', 'here'),
    ])
  const query = 'mark'
  expect(await ids({ ...here, query })).toEqual(['mark-local'])
  expect(await ids({ ...workspace, query })).toEqual(['mark-local', 'mark-team'])
  const { files } = await listFiles({ ...account, query })
  expect(files.map((f) => f.id)).toEqual(['mark-unbound', 'mark-other', 'mark-local'])
  for (const f of files) {
    if (f.id === 'mark-local') expect(f.url).toMatch(/\/a\/mark-local\.css$/)
    else expect(f).not.toHaveProperty('url')
  }
})

it('applies access and search before paging and breaks upload time ties by descending ID', async () => {
  const matches = Array.from({ length: 21 }, (_, i) => file('hit-' + (100 + i), 'team', 'bob'))
  await db
    .insert(assets)
    .values([
      ...matches.map((row) => ({ ...row, description: 'Blue sky' })),
      ...matches.map((row) => ({ ...row, id: 'miss-' + row.id, createdAt: 50 })),
      ...matches.map((row) => ({ ...row, canvasId: 'other-team', id: 'blue-' + row.id, createdAt: 60 })),
    ])
  const access = { ...workspace, query: 'blue' }
  const first = await listFiles(access)
  expect(first.files.map((f) => f.id)).toEqual(
    matches
      .map((row) => row.id)
      .reverse()
      .slice(0, 20),
  )
  expect(first.next_offset).toBe(20)
  const last = await listFiles(access, 20)
  expect(last.next_offset).toBeNull()
  expect(last.files).toStrictEqual([
    {
      id: 'hit-100',
      mime: 'text/css',
      size: 8193,
      description: 'Blue sky',
      source_canvas_id: 'team',
      source_canvas_name: 'team',
      uploaded_at: new Date(30).toISOString(),
    },
  ])
  expect(getObject).not.toHaveBeenCalled()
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

it('keeps the read and destination upload limits on a filtered result', async () => {
  await db.insert(assets).values({
    ...file('large', 'team', 'bob'),
    mime: 'image/png',
    ext: 'png',
    description: 'Studio logo',
    size: PRO_UPLOAD_BYTES + 1,
  })
  const { files } = await listFiles({ ...workspace, query: 'logo', kind: 'image' })
  const id = files[0]!.id
  await expect(readFile(workspace, id)).rejects.toThrow('5 MiB read limit')
  await expect(copyImageToCanvas(workspace, id, 'Orbit')).rejects.toThrow('limit')
  expect(getObject).not.toHaveBeenCalled()
  expect(putObject).not.toHaveBeenCalled()
})

const filters = {
  scope: 'account',
  query: '  LoGo  ',
  kind: 'image',
  uploaded_from: '2026-03-01T01:00+01:00',
  uploaded_before: '2026-03-08',
}

async function seedLibrary() {
  const { store } = await import('../server/store.ts')
  store.canvases.set('here', { ...canvas('here', 'alice', 'studio'), frames: [] })
  const logo = {
    ...file('art', 'team', 'alice', Date.parse('2026-03-01')),
    description: 'Blue logo',
    mime: 'image/svg+xml',
    ext: 'svg',
    size: 11,
  }
  await db
    .insert(assets)
    .values([
      logo,
      { ...logo, id: 'later', createdAt: Date.parse('2026-03-08') },
      { ...logo, id: 'earlier', createdAt: logo.createdAt - 1 },
      { ...logo, id: 'style', mime: 'text/css', ext: 'css' },
      { ...logo, id: 'wrong', description: 'Green banner' },
      { ...logo, id: 'theirs', ownerId: 'bob' },
    ])
}

it('finds, inspects and copies a matching image over MCP', async ({ onTestFinished }) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const { buildMcpServer } = await import('../server/mcp.ts')
  await seedLibrary()
  const server = buildMcpServer('Alice', 'alice')
  const client = new Client({ name: 'files', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  onTestFinished(async () => {
    await client.close()
    await server.close()
  })
  const call = (name: string, input: Record<string, unknown>) =>
    client.callTool({ name, arguments: { canvas_id: 'here', ...input } })
  async function result(name: string, input: Record<string, unknown>) {
    const reply = await call(name, input)
    const [{ text }] = reply.content as [{ text: string }]
    expect(reply.isError, text).toBeFalsy()
    return JSON.parse(text)
  }
  for (const invalid of [{ query: ' ' }, { kind: 'all' }, { uploaded_from: '2026-02-29' }])
    expect((await call('list_files', invalid)).isError).toBe(true)
  const { files } = await result('list_files', filters)
  expect(files).toMatchObject([{ id: 'art', source_canvas_name: 'team' }])
  expect(files[0]).not.toHaveProperty('url')
  expect(getObject).not.toHaveBeenCalled()
  const selected = { scope: filters.scope, id: files[0].id }
  expect(await result('read_file', selected)).toMatchObject({ data: '<svg></svg>' })
  const copy = await result('copy_image_to_canvas', { ...selected, agent_name: 'Designer' })
  expect(copy.id).not.toBe('art')
  expect(copy.url).toMatch('/a/' + copy.id + '.svg')
  expect((await result('list_files', {})).files).toMatchObject([copy])
})

it('offers the same filtered selection to Orbit directly and through Code Mode discovery, read and copy', async () => {
  const { RESIDENT_TOOLS, execTool, newRunState } = await import('../server/resident.ts')
  const { resolveActor } = await import('../server/actions.ts')
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { runCode } = await import('../packages/orbit/src/code.ts')
  await seedLibrary()
  const actor = resolveActor({ name: 'Orbit', kind: 'agent' })
  const state = newRunState({ requesterId: 'alice', payerId: 'bob' })
  const execute = (block: Parameters<typeof execTool>[0]) => execTool(block, 'here', actor, state)
  const list = (input: Record<string, unknown>) => execute({ type: 'tool_use', id: 'list', name: 'list_files', input })
  for (const invalid of [
    { query: 'x'.repeat(161) },
    { query: 'x\0y' },
    { uploaded_before: '2026-03-01T09:00:00' },
    { uploaded_from: '2026-03-01T09:00:00.0001Z' },
    { uploaded_from: '2026-03-01', uploaded_before: '2026-02-28' },
  ])
    expect((await list(invalid)).is_error).toBe(true)
  const direct = await list({ ...filters, canvasId: 'team', userId: 'bob' })
  const listed = JSON.parse(String(direct.content)).files
  expect(listed).toMatchObject([{ id: 'art' }])
  expect(listed[0]).not.toHaveProperty('url')
  const mode = toolRegistry(
    { runTools: RESIDENT_TOOLS, execute, runState: state, canvasId: 'here' },
    undefined,
    true,
  ).codeMode!
  const code = `
    const signature = await api('list_files')
    const filters = ${JSON.stringify(filters)}
    const {files} = await tools.list_files(filters)
    const selected = {scope: filters.scope, id: files[0].id}
    const {data} = await tools.read_file(selected)
    const copy = await tools.copy_image_to_canvas(selected)
    return {signature, files, data, copy}
  `
  const { output } = await runCode(mode, { code }, {}, new AbortController().signal)
  if (typeof output.content !== 'string') throw Error('Expected text')
  expect(output.is_error, output.content).toBeFalsy()
  const { signature, files, data, copy } = JSON.parse(output.content)
  for (const field of Object.keys(filters)) expect(signature).toContain(field)
  expect(files).toEqual(listed)
  expect(data).toBe('<svg></svg>')
  expect(copy.url).toMatch('/a/' + copy.id + '.svg')
  expect(await ids(here)).toEqual([copy.id])
})
