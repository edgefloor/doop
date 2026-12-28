import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import { until } from './support/until.ts'
import type { OrbitContext } from '../shared/orbitContext.ts'

let server: Server
let owner: Client
let member: Client
let visitor: Client

beforeAll(async () => {
  server = await startServer({ RESIDENT_TASK_LIMIT: '5' })
  owner = await new Client(server).signUp('owner@orbit.test', 'Owner')
  member = await new Client(server).signUp('member@orbit.test', 'Member')
  visitor = await new Client(server).signUp('visitor@orbit.test', 'Visitor')
}, 70_000)
afterAll(() => server?.stop())

async function canvas(workspaceId?: string) {
  const response = await owner.post('/api/canvases', { name: 'Board', workspaceId })
  expect(response.status).toBe(200)
  return '/api/canvases/' + (await response.json()).id
}

const edit = { scope: 'project', text: 'Keep space', confirmShared: true }
const org = { scope: 'organization', text: 'Team rules', confirmShared: true }
const html = '<!doctype html><html><body><h1>Title</h1><p>First paragraph</p></body></html>'
const frame = async (path: string) =>
  (await (await owner.post(path + '/frames', { name: 'Hero', html })).json()) as { id: string; updatedAt: number }

it('keeps project data within the workspace and checks membership and explicit consent on every change', async () => {
  const workspaceId = (await (await owner.post('/api/workspaces', { name: 'North' })).json()).id
  const otherId = (await (await owner.post('/api/workspaces', { name: 'South' })).json()).id
  expect((await owner.post('/api/workspaces/' + workspaceId + '/members', { email: 'member@orbit.test' })).ok).toBe(
    true,
  )
  const board = await canvas(workspaceId)
  const path = board + '/orbit-instructions'
  const sibling = (await canvas(workspaceId)) + '/orbit-instructions'
  const other = await canvas(otherId)
  expect((await new Client(server).get(path)).status).toBe(401)
  expect((await visitor.get(path)).status).toBe(403)
  expect((await owner.put(path, { ...edit, confirmShared: false })).status).toBe(400)
  expect((await owner.put(path, { ...org, workspaceId: otherId })).status).toBe(400)
  expect((await owner.put(path, org)).ok).toBe(true)
  expect((await member.put(path, org)).status).toBe(403)
  expect(await (await member.put(path, edit)).json()).toEqual({
    project: { text: edit.text, canEdit: true },
    organization: { text: org.text, canEdit: false },
  })
  expect(await (await member.get(sibling)).json()).toMatchObject({
    project: { text: '' },
    organization: { text: org.text },
  })
  expect(await (await owner.get(other + '/orbit-instructions')).json()).toMatchObject({ organization: { text: '' } })
  const reference = { context: { references: [{ kind: 'organization' }] } }
  expect((await owner.post(other + '/orbit-context', reference)).status).toBe(409)
  expect((await member.post(board + '/orbit-context', reference)).status).toBe(200)
  expect((await owner.put(board + '/workspace', { workspaceId: otherId })).ok).toBe(true)
  expect((await member.get(path)).status).toBe(403)
  // The owner still has access to both organizations, but the edit began before the move.
  expect((await owner.put(path, { ...org, expectedWorkspaceId: workspaceId })).status).toBe(403)
  expect((await owner.put(path, { ...edit, expectedWorkspaceId: workspaceId })).status).toBe(403)
  expect(await (await owner.get(path)).json()).toMatchObject({ project: { text: '' }, organization: { text: '' } })
  expect((await owner.put(sibling, { ...org, text: '' })).ok).toBe(true)
  expect(await (await member.get(sibling)).json()).toMatchObject({ organization: { text: '' } })
})

it('allows viewers to copy stable references, requires comment access to stamp and never queues a handoff', async () => {
  const board = await canvas()
  const path = board + '/orbit-context'
  const f = await frame(board)
  const scope = { frameId: f.id, selector: 'body > h1', frameUpdatedAt: f.updatedAt }
  await owner.put(board + '/orbit-instructions', edit)
  await owner.patch(board, { linkAccess: 'view' })
  expect((await visitor.post(path, { context: { scope: { frameId: f.id } } })).ok).toBe(true)
  expect((await visitor.post(path, { context: { scope } })).status).toBe(403)
  await owner.patch(board, { linkAccess: 'comment' })
  const result = await visitor.post(path, { context: { scope } })
  expect(result.status).toBe(200)
  const { context } = await result.json()
  expect(context.scope.selector).toBe(`[data-tondo-id="${context.scope.elementId}"]`)
  await owner.patch(board, { linkAccess: 'view' })
  expect((await visitor.post(path, { context })).ok).toBe(true)
  const moved = html.replace('<h1>', `<h1>New</h1><h1 data-tondo-id="${context.scope.elementId}">`)
  expect((await owner.patch('/api/frames/' + f.id, { html: moved })).ok).toBe(true)
  expect((await visitor.post(path, { context })).ok).toBe(true)
  expect((await owner.post(path, { context: { scope } })).status).toBe(409)
  expect((await owner.delete('/api/frames/' + f.id)).ok).toBe(true)
  expect((await visitor.post(path, { context })).status).toBe(409)
  await owner.patch(board, { linkAccess: 'edit' })
  expect(await (await visitor.get(board + '/orbit-instructions')).json()).toEqual({
    project: { text: '', canEdit: false },
  })
  expect((await visitor.put(board + '/orbit-instructions', edit)).status).toBe(403)
  expect((await visitor.post(path, { context: { references: [{ kind: 'project' }] } })).status).toBe(409)
  expect(await server.sql(`select id from tasks where canvas_id='${board.split('/').pop()}'`)).toEqual([])
})

it('validates every target, version and reference before allowance, and persists only ids on the card', async () => {
  const board = await canvas()
  const local = await frame(board)
  const other = await frame(await canvas())
  const path = board + '/cards'
  const used = async () => (await (await owner.get('/api/agent-allowance')).json()).used
  const send = (context: OrbitContext) => owner.post(path, { title: 'Check', context })
  const scope = { frameId: local.id }
  const bad = { frameId: other.id }
  expect((await send({ scope: { ...scope, additionalTargets: [bad] } })).status).toBe(409)
  expect((await send({ scope: { ...scope, elementId: 'abc123' } })).status).toBe(409)
  expect((await send({ scope: { ...scope, selector: 'body > h1', frameUpdatedAt: 0 } })).status).toBe(409)
  expect((await send({ references: [{ kind: 'frame', ...bad }] })).status).toBe(409)
  expect((await send({ references: [{ kind: 'guideline', name: 'missing' }] })).status).toBe(409)
  expect((await send({ references: [{ kind: 'brand' }] })).status).toBe(409)
  expect(
    (await owner.post(path, { title: 'Check', context: { scope: { frameId: local.id, elementId: '?' } } })).status,
  ).toBe(400)
  const old = await frame(board)
  const changed = await owner.patch('/api/frames/' + old.id, {
    html: '<!doctype html><html><body><main><h2>Beta</h2><section>a completely different design</section></main></body></html>',
  })
  expect(changed.status, await changed.text()).toBe(200)
  await server.settleWrites()
  const [{ id: versionId }] = await (await owner.get('/api/frames/' + old.id + '/versions')).json()
  expect((await send({ references: [{ kind: 'version', ...scope, versionId }] })).status).toBe(409)
  expect(await used()).toBe(0)
  await owner.put(board + '/orbit-instructions', edit)
  const context: OrbitContext = {
    scope: {
      ...scope,
      selector: 'body > p',
      frameUpdatedAt: local.updatedAt,
      additionalTargets: [{ ...scope, selector: 'body > h1', frameUpdatedAt: local.updatedAt }],
    },
    references: [{ kind: 'project' }, { kind: 'version', frameId: old.id, versionId }],
  }
  const response = await send(context)
  const card = await response.json()
  expect(response.status, JSON.stringify(card)).toBe(200)
  expect(card.scope.elementId).toBeTruthy()
  expect(card.scope.additionalTargets[0].elementId).toBeTruthy()
  expect(card.context.scope).toEqual(card.scope)
  expect(JSON.stringify(card)).not.toContain(edit.text)
  await server.settleWrites()
  expect(await server.sql(`select orbit_context from tasks where id='${card.id}'`)).toEqual([
    { orbit_context: card.context },
  ])
  await until(() => server.dropIdle(board.split('/').pop()), { interval: 50, what: 'the board to leave memory' })
  expect((await (await send(card.context)).json()).submission).toBe('existing')
  expect((await (await send({ scope: card.scope })).json()).submission).toBe('queue')
  expect((await owner.post(path + '/' + card.id + '/stop')).ok).toBe(true)
  await owner.put(board + '/orbit-instructions', { ...edit, text: '' })
  expect((await owner.post(path + '/' + card.id + '/retry')).status).toBe(409)
  expect(await used()).toBe(2)
  expect((await owner.post(path + '/' + card.id + '/done')).ok).toBe(true)
  await server.settleWrites()
  expect(await server.sql(`select orbit_context from tasks where id='${card.id}'`)).toEqual([{ orbit_context: null }])
})

it('keeps otherwise identical unselected requests distinct by the page in view', async () => {
  const board = await canvas()
  const { pages } = await (await owner.get(board)).json()
  const original = pages[0].id
  const another = { id: 'next', name: 'Private name' }
  expect((await owner.put(board + '/pages', { pages: [...pages, another], expectedPages: pages })).ok).toBe(true)
  const submit = (viewingPageId: string) =>
    owner.post(board + '/cards', { title: 'Refine this page', context: { viewingPageId } })
  expect((await submit('unknown')).status).toBe(409)
  const first = await (await submit(original)).json()
  const second = await (await submit(another.id)).json()
  expect(first.submission).toBe('queue')
  expect(second.submission).toBe('queue')
  expect(first.id).not.toBe(second.id)
  expect(first.scope).toBeUndefined()
  expect(first.context).toEqual({ viewingPageId: original })
  expect(second.context).toEqual({ viewingPageId: another.id })
  expect((await (await submit(original)).json()).submission).toBe('existing')
  expect((await owner.put(board + '/pages', { pages, expectedPages: [...pages, another] })).ok).toBe(true)
  expect((await owner.post(board + '/orbit-context', { context: second.context })).status).toBe(409)
})
