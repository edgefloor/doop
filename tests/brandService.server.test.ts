import { afterAll, beforeAll, expect, it } from 'vitest'
import type { BrandContent, BrandReview, BrandSave } from '../shared/brands.ts'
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

async function linkedUpdate(content: BrandContent) {
  const { id, version } = await post('save', brand)
  const base = { id, version }
  const { canvasId } = await post('create', { name: 'Linked', application: { kit: base, mode: 'linked' } })
  const next = await post('save', { ...brand, base, content })
  const kit = { id, version: next.version }
  const request = { canvasId, application: { kit, mode: 'linked' } }
  const path = '/api/canvases/' + canvasId
  return { base, request, path, get: async () => (await owner.get(path)).json() }
}

it('keeps whole local tokens, replaces only reviewed conflicts and still applies clean changes', async () => {
  const { base, request, path, get } = await linkedUpdate({
    ...brand.content,
    colors: [
      { name: '--ink', value: '#333' },
      { name: '--paper', value: '#fff' },
    ],
    variants: [{ name: 'Dark', colors: [{ name: '--ink', value: '#ddd' }] }],
    spacing: [],
    typography: [{ name: '--font-body', value: 'Serif' }],
  })
  const tokens = path + '/tokens/'
  expect((await owner.put(tokens + '--ink', { themes: { dark: '#bbb', print: '#000' } })).status).toBe(200)
  expect((await owner.put(tokens + '--radius-card', { value: '8px' })).status).toBe(200)
  expect((await owner.delete(tokens + '--font-body')).status).toBe(200)
  const initial: BrandReview = await post('review', request)
  expect(initial.tokenChanges).toEqual([
    {
      name: '--ink',
      local: true,
      current: { name: '--ink', type: 'color', value: '#111', themes: { dark: '#bbb', print: '#000' } },
      incoming: { name: '--ink', type: 'color', value: '#333', themes: { dark: '#ddd' } },
    },
    { name: '--paper', local: false, incoming: { name: '--paper', type: 'color', value: '#fff' } },
    { name: '--font-body', local: true, incoming: { name: '--font-body', type: 'fontFamily', value: 'Serif' } },
    { name: '--radius-card', local: true, current: { name: '--radius-card', type: 'radius', value: '8px' } },
  ])
  expect(initial.otherChanges).toEqual([{ kind: 'link' }, { kind: 'guide', logos: 0, assets: 0 }])
  expect(initial.previous).toEqual(base)
  expect(initial.otherConflicts).toEqual([])
  expect(initial.conflicts).toHaveLength(3)
  expect(initial.changes).toContain('Remove --ink override for print')
  const partial = { ...request, decisions: { '--ink': 'keep' } }
  const unresolved = await post('review', partial)
  expect(unresolved.conflicts).toHaveLength(2)
  expect((await owner.post(url + 'apply', { ...partial, reviewToken: unresolved.reviewToken })).status).toBe(409)

  const decisions = { '--ink': 'keep', '--font-body': 'keep', '--radius-card': 'replace' }
  const review: BrandReview = await post('review', { ...request, decisions })
  expect(review.tokenChanges).toEqual(initial.tokenChanges)
  expect(review.conflicts).toEqual([])
  expect(review.basis).toEqual(initial.basis)
  expect(review.changes).toEqual([
    'Link Ridge v2',
    expect.stringContaining('Write brand guidelines'),
    'Add --paper · #fff',
    'Remove --radius-card',
  ])
  const apply = { ...request, decisions, reviewToken: review.reviewToken }
  const changed = { ...decisions, '--ink': 'replace' }
  expect((await owner.post(url + 'apply', { ...apply, decisions: changed })).status).toBe(409)
  expect((await owner.post(url + 'apply', { ...apply, decisions: undefined })).status).toBe(409)
  expect((await owner.post(url + 'apply', { ...apply, reviewToken: initial.reviewToken })).status).toBe(409)
  expect((await post('link', request)).kit).toEqual(base)
  await post('apply', apply)
  expect((await get()).tokens).toEqual([
    expect.objectContaining({ name: '--ink', value: '#111', themes: { dark: '#bbb', print: '#000' } }),
    expect.objectContaining({ name: '--paper', value: '#fff' }),
  ])
  expect((await post('link', request)).kit).toEqual(request.application.kit)
})

it('rejects stale decisions and preserves guide conflicts when all token choices are made', async () => {
  const { request, path, base, get } = await linkedUpdate({ ...brand.content, variants: [] })
  const ink = path + '/tokens/--ink'
  expect((await owner.put(ink, { value: '#abc' })).status).toBe(200)
  const update = { ...request, decisions: { '--ink': 'replace' } }
  const { reviewToken, basis } = await post('review', update)
  expect((await owner.put(ink, { value: '#acf' })).status).toBe(200)
  expect((await post('review', update)).basis).not.toEqual(basis)
  expect((await owner.post(url + 'apply', { ...update, reviewToken })).status).toBe(409)
  expect((await owner.put(path + '/guidelines/brand-kit', { markdown: 'Local guide' })).status).toBe(200)
  const blocked = await post('review', update)
  expect(blocked.otherConflicts).toEqual([{ kind: 'guideConflict' }])
  expect(blocked.conflicts).toEqual(['The brand guide has local changes'])
  expect((await owner.post(url + 'apply', { ...update, reviewToken: blocked.reviewToken })).status).toBe(409)
  expect((await get()).tokens).toContainEqual(expect.objectContaining({ name: '--ink', value: '#acf' }))
  expect((await post('link', request)).kit).toEqual(base)
})

it('limits decisions to local differences on the same linked kit and leaves independent copies alone', async () => {
  const { base, request, path, get } = await linkedUpdate({ ...brand.content, variants: [] })
  const { canvasId } = await post('create', { name: 'Copy', application: { kit: base, mode: 'copy' } })
  const copy = '/api/canvases/' + canvasId
  const other = await post('save', { ...brand, name: 'Other' })
  const decisions = { '--ink': 'replace' }
  expect((await owner.post(url + 'review', { ...request, decisions })).status).toBe(409)
  for (const canvas of [path, copy]) {
    expect((await owner.put(canvas + '/tokens/--ink', { value: '#abc', themes: { print: '#def' } })).status).toBe(200)
  }
  for (const input of [
    { ...request, canvasId },
    { ...request, application: { ...request.application, mode: 'copy' } },
    { ...request, application: { kit: base, mode: 'linked' } },
    { ...request, application: { kit: other, mode: 'linked' } },
  ]) {
    const review = await post('review', input)
    expect(review.tokenChanges).toContainEqual(expect.objectContaining({ name: '--ink', local: false }))
    expect(review.otherConflicts).toContainEqual({ kind: 'tokenConflict', name: '--ink' })
    expect((await owner.post(url + 'review', { ...input, decisions })).status).toBe(409)
    expect((await owner.post(url + 'apply', { ...input, decisions, reviewToken: review.reviewToken })).status).toBe(409)
  }
  for (const invalid of [null, [], { '--ink': 'force' }, { ink: 'keep' }]) {
    expect((await owner.post(url + 'review', { ...request, decisions: invalid })).status).toBe(400)
  }
  expect((await owner.post(url + 'review', { ...request, decisions: { '--unknown': 'keep' } })).status).toBe(409)
  const { reviewToken } = await post('review', { ...request, decisions })
  expect((await viewer.post(url + 'apply', { ...request, decisions, reviewToken })).status).toBe(404)
  await post('apply', { ...request, decisions, reviewToken })
  const { tokens } = await get()
  expect(tokens[0].value).toBe('#111')
  expect(tokens[0].themes).toBeUndefined()
  expect((await (await owner.get(copy)).json()).tokens[0].value).toBe('#abc')
  expect(await post('link', { canvasId })).toBeNull()
})

it('blocks missing alias targets and cycles introduced by keeping a local theme override', async () => {
  const { request, path, get } = await linkedUpdate({
    ...brand.content,
    colors: [{ name: '--ink', value: 'var(--radius-card)' }],
    variants: [],
    typography: [],
  })
  const radius = path + '/tokens/--radius-card'
  expect((await owner.delete(radius)).status).toBe(200)
  const keep = { ...request, decisions: { '--radius-card': 'keep' } }
  const missing = await post('review', keep)
  expect(missing.otherConflicts).toEqual([{ kind: 'aliasConflict', name: '--ink' }])
  expect(missing.conflicts.join(' ')).toContain('--radius-card')
  expect((await owner.post(url + 'apply', { ...keep, reviewToken: missing.reviewToken })).status).toBe(409)
  expect(
    (
      await owner.post(path + '/tokens', {
        name: '--radius-card',
        type: 'radius',
        value: '9px',
        themes: { dark: 'var(--ink)' },
      })
    ).status,
  ).toBe(200)
  const cycle = await post('review', keep)
  expect(cycle.conflicts.join(' ')).toContain('loop')
  expect((await owner.post(url + 'apply', { ...keep, reviewToken: cycle.reviewToken })).status).toBe(409)
  const replace = { ...request, decisions: { '--radius-card': 'replace' } }
  const review = await post('review', replace)
  expect(review.conflicts).toEqual([])
  await post('apply', { ...replace, reviewToken: review.reviewToken })
  expect((await get()).tokens).toEqual([
    expect.objectContaining({ name: '--ink', value: 'var(--radius-card)' }),
    expect.objectContaining({ name: '--radius-card', value: '12px' }),
  ])
})

it('keeps removed tokens intact and only deletes alias targets after their local dependants', async () => {
  const { request, path, get } = await linkedUpdate({ ...brand.content, typography: [], spacing: [] })
  const font = path + '/tokens/--font-body'
  const radius = path + '/tokens/--radius-card'
  expect((await owner.put(font, { value: 'var(--radius-card)' })).status).toBe(200)
  expect((await owner.put(radius, { description: 'Custom corners for July' })).status).toBe(200)
  const decisions = { '--font-body': 'keep', '--radius-card': 'replace' }
  const blocked = await post('review', { ...request, decisions })
  expect(blocked.conflicts.join(' ')).toContain('--font-body')
  expect((await owner.post(url + 'apply', { ...request, decisions, reviewToken: blocked.reviewToken })).status).toBe(
    409,
  )
  const replace = { ...request, decisions: { ...decisions, '--font-body': 'replace' } }
  expect((await post('review', replace)).conflicts).toEqual([])
  const keep = { ...request, decisions: { ...decisions, '--radius-card': 'keep' } }
  const { reviewToken } = await post('review', keep)
  const before = await get()
  await post('apply', { ...keep, reviewToken })
  expect((await get()).tokens).toEqual(before.tokens)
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
