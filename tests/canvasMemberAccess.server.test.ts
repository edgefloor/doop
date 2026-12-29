import { afterAll, beforeAll, expect, it } from 'vitest'
import type { CanvasSharing } from '../src/lib/api.ts'
import { Client, sharedServer, type Server } from './harness.ts'

let server: Server
let owner: Client
let admin: Client
let viewer: Client
let editor: Client

async function account(name: string) {
  const client = await new Client(server).signUp(`member-access-${name}@test.dev`, name)
  const { id } = (await (await client.get('/api/me')).json()) as { id: string }
  return { client, id }
}

beforeAll(async () => {
  server = await sharedServer()
  const maker = await account('Maker')
  const manager = await account('Admin')
  const lead = await account('Lead')
  const member = await account('Editor')
  const reader = await account('Viewer')
  owner = maker.client
  admin = manager.client
  editor = member.client
  viewer = reader.client

  // Seed the rows before opening the canvases, without issuing invitations.
  await server.sql(`insert into workspaces (id, name, owner_id, created_at, updated_at)
    values ('ma-team', 'Studio', '${lead.id}', 0, 0)`)
  await server.sql(`insert into workspace_members (workspace_id, user_id, role, added_by, added_at) values
    ('ma-team', '${lead.id}', 'owner', '${lead.id}', 0),
    ('ma-team', '${manager.id}', 'admin', '${lead.id}', 0),
    ('ma-team', '${maker.id}', 'member', '${lead.id}', 0),
    ('ma-team', '${member.id}', 'member', '${lead.id}', 0),
    ('ma-team', '${reader.id}', 'member', '${lead.id}', 0)`)
  await server.sql(`insert into folders (id, workspace_id, parent_id, name, access, created_by, created_at, updated_at) values
    ('ma-root', 'ma-team', null, 'Root', 'none', '${lead.id}', 0, 0),
    ('ma-child', 'ma-team', 'ma-root', 'Child', null, '${lead.id}', 0, 0)`)
  await server.sql(`insert into user_groups (id, workspace_id, name, created_by, created_at, updated_at)
    values ('ma-group', 'ma-team', 'Design', '${lead.id}', 0, 0)`)
  await server.sql(`insert into user_group_members (group_id, user_id, added_by, added_at)
    values ('ma-group', '${member.id}', '${lead.id}', 0)`)
  await server.sql(`insert into folder_grants (folder_id, principal_type, principal_id, role, added_by, added_at) values
    ('ma-root', 'user', '${maker.id}', 'edit', '${lead.id}', 0),
    ('ma-root', 'user', '${member.id}', 'comment', '${lead.id}', 0),
    ('ma-root', 'group', 'ma-group', 'approve', '${lead.id}', 0)`)
  await server.sql(`insert into canvases (id, name, owner_id, workspace_id, folder_id, link_access, created_at, updated_at) values
    ('ma-nested', 'Nested', '${maker.id}', 'ma-team', 'ma-child', null, 0, 0),
    ('ma-link', 'Link', '${reader.id}', 'ma-team', 'ma-child', 'edit', 0, 0),
    ('ma-top', 'Top', '${maker.id}', 'ma-team', null, null, 0, 0),
    ('ma-personal', 'Personal', '${maker.id}', null, null, 'edit', 0, 0)`)
  await server.sql(`insert into canvas_members (canvas_id, user_id, role, added_by, added_at) values
    ('ma-nested', '${member.id}', 'view', '${maker.id}', 1),
    ('ma-nested', '${reader.id}', 'view', '${maker.id}', 2),
    ('ma-nested', '${lead.id}', 'comment', '${maker.id}', 3),
    ('ma-nested', '${manager.id}', null, '${maker.id}', 4),
    ('ma-link', '${member.id}', 'comment', '${lead.id}', 1),
    ('ma-top', '${reader.id}', 'view', '${maker.id}', 1),
    ('ma-personal', '${member.id}', 'view', '${maker.id}', 1)`)
}, 70_000)

afterAll(() => server?.stop())

async function sharing(client: Client, canvas: string) {
  const response = await client.get(`/api/canvases/${canvas}/members?access=1`)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return (await response.json()) as CanvasSharing
}

it('reports the strongest root folder grant separately from invitations and workspace administration', async () => {
  const { members: rows, canManage } = await sharing(owner, 'ma-nested')
  expect(canManage).toBe(true)
  expect(rows).toHaveLength(5)
  const byName = new Map(rows.map((row) => [row.name, row]))
  expect(byName.get('Maker')).not.toHaveProperty('inherited')
  expect(byName.get('Editor')).toMatchObject({ role: 'view', inherited: { source: 'folder', role: 'edit' } })
  expect(byName.get('Viewer')).toMatchObject({ role: 'view', inherited: null })
  expect(byName.get('Lead')).toMatchObject({ role: 'comment', inherited: { source: 'workspace', role: 'edit' } })
  expect(byName.get('Admin')).toMatchObject({ role: 'edit', inherited: { source: 'workspace', role: 'edit' } })
})

it('shows a workspace admin the top-level workspace grant without adding other workspace members', async () => {
  const { members: rows, canManage } = await sharing(admin, 'ma-top')
  expect(canManage).toBe(true)
  expect(rows).toHaveLength(2)
  expect(rows.find((row) => !row.owner)).toMatchObject({
    name: 'Viewer',
    role: 'view',
    inherited: { source: 'workspace', role: 'edit' },
  })
})

it('does not count a share link as inherited access on a personal canvas', async () => {
  const { members: rows, linkAccess } = await sharing(owner, 'ma-personal')
  expect(linkAccess).toBe('edit')
  expect(rows.find((row) => !row.owner)).toMatchObject({ role: 'view', inherited: null })
})

it('keeps inheritance private from ordinary viewers and editors even on their own rows', async () => {
  for (const client of [viewer, editor]) {
    const { members: rows, canManage } = await sharing(client, 'ma-nested')
    expect(canManage).toBe(false)
    expect(rows).toHaveLength(5)
    for (const row of rows) expect(row).not.toHaveProperty('inherited')
  }
})

it('withholds inheritance when the canvas creator can only edit through the link', async () => {
  const { members: rows, canManage } = await sharing(viewer, 'ma-link')
  expect(canManage).toBe(false)
  expect(rows).toHaveLength(2)
  for (const row of rows) expect(row).not.toHaveProperty('inherited')
})

it('keeps the plain members response compatible and free of workspace information', async () => {
  const rows = await (await owner.get('/api/canvases/ma-top/members')).json()
  expect(rows).toHaveLength(2)
  for (const row of rows) expect(row).not.toHaveProperty('inherited')
})
