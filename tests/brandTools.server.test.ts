import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, sharedServer, type Server } from './harness.ts'
import type { BrandSave } from '../shared/brands.ts'
import { resourceChoices } from '../shared/tondoResources.ts'

let server: Server
let owner: Client
let visitor: Client
const root = '/api/tondo/brands/'
const brand: BrandSave = {
  name: 'North',
  visibility: 'personal',
  content: {
    colors: [{ name: '--color-ink', value: '#111111' }],
    variants: [{ name: 'dark', colors: [{ name: '--color-ink', value: '#eeeeee' }] }],
    typography: [{ name: '--font-body', value: 'Inter' }],
    spacing: [{ name: '--spacing-gap', value: '16px' }],
    guidelines: 'Give the logo breathing room.',
    components: [],
    assets: [],
    logos: [],
  },
}
beforeAll(async () => {
  server = await sharedServer()
  owner = await new Client(server).signUp('brand-author@example.test', 'Owner')
  visitor = await new Client(server).signUp('brand-reader@example.test', 'Reader')
}, 70000)
afterAll(() => server?.stop())

async function tool(secret: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(server.base + '/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + secret,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { agent_name: 'Codex', ...args } },
    }),
  })
  expect(response.status).toBe(200)
  const { result } = await response.json()
  return result
}

it('guards the website import and membership before making a capture', async () => {
  expect((await owner.post(root + 'website', { url: 'https://example.org' })).status).toBe(400)
  expect((await owner.post(root + 'website', { url: 'http://127.0.0.1/', authorized: true })).status).toBe(422)
  expect((await owner.get(resourceChoices.brands + '?workspaceId=missing')).status).toBe(403)
  expect((await new Client(server).get(resourceChoices.brands)).status).toBe(401)
})

it('shares permissions, version pins, and reviewed changes between HTTP and MCP', async () => {
  const canvas = await (await owner.post('/api/canvases', { name: 'Source' })).json()
  const file = await (
    await owner.req('/api/canvases/' + canvas.id + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    })
  ).json()
  const assetId = new URL(file.url).pathname.split('/').pop()!.split('.')[0]!
  const content = { ...brand.content, logos: [{ assetId, name: 'Logo' }] }
  const saved = await owner.post(root + 'save', { ...brand, content })
  expect(saved.status, await saved.clone().text()).toBe(200)
  const { id, version } = await saved.json()
  const pin = { kit_id: id, version }
  const ownerKey = (await (await owner.post('/api/agent-keys', { name: 'Studio' })).json()).secret
  const visitorKey = (await (await visitor.post('/api/agent-keys', { name: 'Studio' })).json()).secret
  const list = await tool(ownerKey, 'list_brand_kits', {})
  expect(JSON.parse(list.content[0].text).items).toContainEqual({
    id,
    version,
    name: brand.name,
    visibility: 'personal',
  })
  expect((await tool(visitorKey, 'get_brand_kit', pin)).isError).toBe(true)
  expect((await tool(visitorKey, 'get_brand_asset', { ...pin, asset_id: assetId })).isError).toBe(true)
  expect((await tool(ownerKey, 'get_brand_asset', { ...pin, asset_id: assetId })).content[1].type).toBe('image')
  const image = root + id + '/' + version + '/assets/' + assetId
  expect((await visitor.get(image)).status).toBe(404)
  expect((await owner.get(image)).headers.get('content-type')).toContain('image/png')
  expect((await visitor.post(root + 'save', { ...brand, content })).status).toBe(403)

  const args = { ...pin, canvas_id: canvas.id, mode: 'linked' }
  const review = await tool(ownerKey, 'review_brand_kit', args)
  expect(review.isError, JSON.stringify(review)).not.toBe(true)
  const review_token = JSON.parse(review.content[0].text).reviewToken
  expect((await tool(ownerKey, 'apply_brand_kit', { ...args, review_token: 'stale' })).isError).toBe(true)
  const applied = await tool(ownerKey, 'apply_brand_kit', { ...args, review_token })
  expect(applied.isError, JSON.stringify(applied)).not.toBe(true)
  const audit = await tool(ownerKey, 'check_brand_consistency', args)
  expect(JSON.parse(audit.content[0].text)).toMatchObject({
    missing: [],
    changed: [],
    guidelinesMatch: true,
    link: { kit: { id, version } },
  })
  const copy = await owner.post(root + 'create', {
    name: 'New project',
    application: { kit: { id, version }, mode: 'copy' },
  })
  expect(copy.status, await copy.clone().text()).toBe(200)
  const { canvasId } = await copy.json()
  expect(await (await owner.post(root + 'link', { canvasId })).json()).toBeNull()
  const copied = await (await owner.get('/api/canvases/' + canvasId)).json()
  expect(copied.tokens).toContainEqual(expect.objectContaining({ name: '--color-ink', themes: { dark: '#eeeeee' } }))
  expect(copied.guidelines[0].markdown).toContain(brand.content.guidelines)
  expect(copied.guidelines[0].markdown).not.toContain(assetId)
})

it('keeps new uploads in the private picker until a version publishes them', async () => {
  const { id: workspaceId } = await (await owner.post('/api/workspaces', { name: 'Identity' })).json()
  const scope = '?workspaceId=' + workspaceId
  const upload = await owner.req(root + 'uploads' + scope, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('Logo silver.svg') },
    body: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8" /></svg>',
  })
  expect(upload.status, await upload.clone().text()).toBe(200)
  const { id, name, url } = await upload.json()
  expect(name).toBe('Logo silver.svg')
  expect((await owner.get(url)).status).toBe(200)
  expect((await owner.get(root + 'uploads/' + id)).status).toBe(404)
  expect((await visitor.get(url)).status).toBe(403)
  expect((await owner.get('/a/' + id + '.svg')).status).toBe(404)
  expect(await (await owner.get(root + 'assets' + scope)).json()).toContainEqual({ id, name, url })
  const draft = { ...brand, content: { ...brand.content, logos: [{ assetId: id, name }] } }
  expect((await owner.post(root + 'save', draft)).status).toBe(403)
  const saved = await owner.post(root + 'save' + scope, draft)
  expect(saved.status, await saved.clone().text()).toBe(200)
  const kit = await saved.json()
  const response = await owner.post(root + 'create' + scope, { name: 'Studio', application: { kit, mode: 'linked' } })
  expect(response.status, await response.clone().text()).toBe(200)
  const { canvasId } = await response.json()
  const canvas = await (await owner.get('/api/canvases/' + canvasId)).json()
  const copy = canvas.guidelines[0].markdown.match(/\/a\/[\w-]+\.svg/)[0]
  expect(copy).not.toContain(id)
  expect((await owner.get(copy)).status).toBe(200)
})

it('requires a platform role to publish across workspaces, including a new version', async () => {
  const author = await new Client(server).signUp('brand-instructor@example.test', 'Instructor')
  const draft = { ...brand, visibility: 'platform' }
  expect((await author.post(root + 'save', draft)).status).toBe(403)
  await server.sql(`update "user" set role = 'admin' where email = 'brand-instructor@example.test'`)
  const result = await author.post(root + 'save', draft)
  expect(result.status, await result.clone().text()).toBe(200)
  const { id, version } = await result.json()
  expect((await visitor.post(root + 'read', { kit: { id, version } })).status).toBe(200)
  expect((await visitor.post(root + 'save', { ...draft, base: { id, version } })).status).toBe(403)
  await server.sql(`update "user" set role = null where email = 'brand-instructor@example.test'`)
  expect((await author.post(root + 'save', { ...draft, base: { id, version } })).status).toBe(403)
})
