import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, sharedServer, type Server } from './harness.ts'

let server: Server
let owner: Client
let ownerKey: string
let visitorKey: string
let canvasId: string

beforeAll(async () => {
  server = await sharedServer()
  owner = await new Client(server).signUp('orbit-mcp-owner@test.dev', 'Designer')
  const visitor = await new Client(server).signUp('orbit-mcp-visitor@test.dev', 'Visitor')
  ownerKey = (await (await owner.post('/api/agent-keys', { name: 'designer' })).json()).secret
  visitorKey = (await (await visitor.post('/api/agent-keys', { name: 'visitor' })).json()).secret
  canvasId = (await (await owner.post('/api/canvases', { name: 'Private project' })).json()).id
}, 70_000)
afterAll(() => server?.stop())

async function read(secret: string, name: string, args: Record<string, string>) {
  const response = await fetch(server.base + '/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  expect(response.status).toBe(200)
  const { result } = await response.json()
  return { error: Boolean(result.isError), text: JSON.stringify(result.content) }
}

it('passes only pointers to Codex and rechecks authorization when an MCP client follows them', async () => {
  const root = '/api/canvases/' + canvasId
  const setting = await owner.put(root + '/orbit-instructions', {
    scope: 'project',
    text: 'Private project guidance',
    confirmShared: true,
  })
  expect(setting.status).toBe(200)
  const { id } = await (
    await owner.post(root + '/frames', { name: 'Draft', html: '<main>Private history</main>' })
  ).json()
  const current = '<main><button>Apply</button><button>Next</button></main>'
  const frame = await (await owner.patch('/api/frames/' + id, { html: current })).json()
  const [version] = await (await owner.get('/api/frames/' + id + '/versions')).json()
  const target = (n: number) => ({
    frameId: id,
    selector: `main > button:nth-of-type(${n})`,
    frameUpdatedAt: frame.updatedAt,
  })
  const response = await owner.post(root + '/orbit-context', {
    context: {
      scope: { ...target(2), additionalTargets: [target(1)] },
      references: [{ kind: 'project' }, { kind: 'version', frameId: id, versionId: version.id }],
    },
  })
  expect(response.status).toBe(200)
  const { context } = await response.json()
  expect(JSON.stringify(context)).not.toMatch(/Private|button|Apply|Next/)
  expect(context.scope.elementId).toMatch(/^[a-z0-9]{6}$/)
  expect(context.scope.additionalTargets[0].elementId).toMatch(/^[a-z0-9]{6}$/)
  expect(context.scope.additionalTargets[0].elementId).not.toBe(context.scope.elementId)
  const instructions = { canvas_id: canvasId, scope: 'project' }
  const historical = { frame_id: id, version_id: version.id }
  expect((await read(ownerKey, 'get_orbit_instructions', instructions)).text).toContain('Private project guidance')
  expect((await read(ownerKey, 'get_frame_version', historical)).text).toContain('Private history')
  expect((await read(ownerKey, 'get_frame_version', { ...historical, version_id: 'unrelated' })).error).toBe(true)
  for (const denial of [
    await read(visitorKey, 'get_orbit_instructions', instructions),
    await read(visitorKey, 'get_frame_version', historical),
  ]) {
    expect(denial.error).toBe(true)
    expect(denial.text).not.toContain('Private')
  }
  expect((await (await owner.get(root)).json()).frames[0].html).toContain('Apply')
})
