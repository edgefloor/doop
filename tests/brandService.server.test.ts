import { afterAll, beforeAll, expect, it } from 'vitest'
import type { BrandSave } from '../shared/brands.ts'
import { Client, sharedServer, type Server } from './harness.ts'

const url = '/api/tondo/brands/'
const brand: BrandSave = {
  name: 'Ridge',
  visibility: 'personal',
  content: {
    guidelines: 'Keep labels short.',
    logos: [],
    assets: [],
    colors: [{ name: '--ink', value: '#111' }],
    variants: [{ name: 'Dark', colors: [{ name: '--ink', value: '#eee' }] }],
    spacing: [{ name: '--radius-card', value: '12px' }],
    typography: [{ name: '--font-body', value: 'Inter' }],
    components: [{ name: 'Pill', html: '<style>button { color:var(--ink) }</style><button>Learn</button>' }],
  },
}
let server: Server
let owner: Client
let viewer: Client
beforeAll(async () => {
  server = await sharedServer()
  owner = await new Client(server).signUp('brand-service-owner@test.dev', 'Brand owner')
  viewer = await new Client(server).signUp('brand-service-viewer@test.dev', 'Brand viewer')
}, 70000)
afterAll(() => server?.stop())

async function post(path: string, body: unknown) {
  const response = await owner.post(url + path, body)
  expect(response.status, await response.clone().text()).toBe(200)
  return response.json()
}

it('pins immutable versions, reviews native component changes and refuses stale or conflicting updates', async () => {
  const { id, version } = await post('save', brand)
  const base = { id, version }
  const create = { name: 'Pins', application: { kit: base, mode: 'linked' } }
  const { canvasId } = await post('create', create)
  const canvas = '/api/canvases/' + canvasId
  const get = async () => (await owner.get(canvas)).json()
  const first = await get()
  expect(first.tokenThemes).toEqual(['dark'])
  expect(first.components).toContainEqual(expect.objectContaining({ name: 'Pill' }))
  expect(first.tokens).toContainEqual(expect.objectContaining({ name: '--radius-card', type: 'radius' }))
  const proposal = await post('extract', { canvasId })
  expect(proposal.colors).toEqual(brand.content.colors)
  expect(proposal.components[0].html).toContain('Learn')
  expect(proposal.variants[0].name).toBe('dark')
  const next = {
    ...brand,
    base,
    content: {
      ...brand.content,
      colors: [{ name: '--ink', value: '#333' }],
      components: [{ name: 'Pill', html: '<button>Go</button>' }],
    },
  }
  const results = await Promise.all([owner.post(url + 'save', next), owner.post(url + 'save', next)])
  expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409])
  expect((await post('read', { kit: base })).content).toEqual(brand.content)
  expect(await post('link', { canvasId })).toEqual({ kit: base, latest: 2 })
  const request = { canvasId, application: { kit: { id, version: 2 }, mode: 'linked' } }
  const { reviewToken, conflicts } = await post('review', request)
  expect(conflicts).toEqual([])
  expect(
    (
      await owner.post(url + 'apply', {
        ...request,
        application: { ...request.application, mode: 'copy' },
        reviewToken,
      })
    ).status,
  ).toBe(409)
  await post('apply', { ...request, reviewToken })
  const updated = await get()
  expect(updated.components[0].id).toBe(first.components[0].id)
  expect(updated.components[0].template).toContain('Go')
  expect(updated.tokens).toContainEqual(expect.objectContaining({ name: '--ink', value: '#333' }))
  const back = { canvasId, application: create.application }
  const stale = await post('review', back)
  expect((await owner.put(canvas + '/tokens/--ink', { value: '#abc' })).status).toBe(200)
  expect((await owner.post(url + 'apply', { ...back, reviewToken: stale.reviewToken })).status).toBe(409)
  const conflict = await post('review', back)
  expect(conflict.conflicts.join(' ')).toContain('--ink')
  expect((await owner.post(url + 'apply', { ...back, reviewToken: conflict.reviewToken })).status).toBe(409)
  expect((await get()).tokens).toContainEqual(expect.objectContaining({ name: '--ink', value: '#abc' }))
  expect((await post('link', { canvasId })).kit.version).toBe(2)
})

it('isolates personal, workspace and platform publications, extraction and destinations', async () => {
  const { id: workspace } = await (await owner.post('/api/workspaces', { name: 'Ridge' })).json()
  const query = '?workspaceId=' + workspace
  const add = await owner.post('/api/workspaces/' + workspace + '/members', { email: 'brand-service-viewer@test.dev' })
  expect(add.status).toBe(200)
  const shared = await post('save' + query, { ...brand, visibility: 'organization' })
  const personal = await post('save' + query, brand)
  const list = await (await viewer.get(url + 'versions' + query)).json()
  expect(list.items).toContainEqual(expect.objectContaining({ id: shared.id }))
  expect(list.items).not.toContainEqual(expect.objectContaining({ id: personal.id }))
  expect((await owner.post(url + 'read', { kit: personal })).status).toBe(404)
  expect((await viewer.post(url + 'save' + query, { ...brand, visibility: 'platform' })).status).toBe(403)
  const { id: canvasId } = await (await owner.post('/api/canvases', { name: 'Private' })).json()
  expect((await viewer.post(url + 'extract', { canvasId })).status).toBe(403)
  expect(
    (await owner.post(url + 'review' + query, { canvasId, application: { kit: shared, mode: 'copy' } })).status,
  ).toBe(404)
  expect(
    (await viewer.post(url + 'review' + query, { canvasId, application: { kit: shared, mode: 'copy' } })).status,
  ).toBe(403)
})

it('carries only published images into personal copies after the source canvas disappears', async () => {
  const { id: workspace } = await (await owner.post('/api/workspaces', { name: 'Ridge assets' })).json()
  const query = '?workspaceId=' + workspace
  const add = await owner.post('/api/workspaces/' + workspace + '/members', { email: 'brand-service-viewer@test.dev' })
  expect(add.status).toBe(200)
  const { id } = await (await owner.post('/api/canvases', { name: 'Artwork', workspaceId: workspace })).json()
  const path = '/api/canvases/' + id
  async function upload() {
    const response = await owner.req(path + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>',
    })
    expect(response.status, await response.clone().text()).toBe(200)
    const { url } = await response.json()
    return { name: 'Symbol', assetId: new URL(url).pathname.split('/').pop()!.split('.')[0]! }
  }
  const published = await upload()
  const unpublished = await upload()
  const content = { ...brand.content, logos: [published] }
  await post('save' + query, { ...brand, content, visibility: 'organization' })
  expect((await owner.delete(path)).status).toBe(200)
  const copied = await viewer.post(url + 'save' + query, { ...brand, content })
  expect(copied.status, await copied.clone().text()).toBe(200)
  expect(
    (await viewer.post(url + 'save' + query, { ...brand, content: { ...content, logos: [unpublished] } })).status,
  ).toBe(403)
})
