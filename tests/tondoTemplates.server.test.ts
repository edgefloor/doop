import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
let owner: Client
let student: Client
const root = '/api/tondo/templates'
const publish = {
  name: 'Folio',
  visibility: 'personal',
  category: 'Site',
  tags: ['portfolio'],
  description: 'A project',
  cover: null,
}
const brand = { kit: { id: 'kit', version: 1 }, mode: 'copy' }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

beforeAll(async () => {
  server = await startServer()
  owner = new Client(server)
  student = new Client(server)
  await owner.signUp('templates-owner@test.dev', 'Author')
  await student.signUp('templates-student@test.dev', 'Student')
}, 60_000)
afterAll(() => server?.stop())

async function ok(response: Promise<Response>) {
  const result = await response
  const body = await result.json()
  expect(result.status, JSON.stringify(body)).toBe(200)
  return body
}

it('restores a pinned selection after edits and deletion, with independent files, links and component IDs', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Private project' }))
  const url = '/api/canvases/' + source.id
  const main = await ok(owner.post(url + '/frames', { name: 'Main' }))
  const next = await ok(owner.post(url + '/frames', { name: 'Next' }))
  const other = await ok(owner.post(url + '/frames', { name: 'Draft' }))
  await ok(owner.put(url + '/pages/' + main.pageId + '/flow-start', { frameId: main.id }))
  const { component } = await ok(
    owner.post(url + '/components', {
      name: 'Badge',
      html: '<div data-figma-component="import-key">Save</div>',
      autoProps: false,
    }),
  )
  const image = await ok(
    owner.req(url + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from(png, 'base64'),
    }),
  )
  const css = await ok(
    owner.req(url + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'text/css' },
      body: 'body{background:url(' + image.url + ')}',
    }),
  )
  const path = '/api/frames/' + main.id
  await ok(
    owner.patch(path, {
      html:
        '<link rel="stylesheet" href="' +
        css.url +
        '"><button data-tondo-action="navigate:' +
        next.id +
        '">Open</button><button data-tondo-action="overlay:' +
        other.id +
        '">Draft</button><tondo-use component="Badge"></tondo-use>',
    }),
  )
  await ok(owner.put(url + '/guidelines/brand', { markdown: 'Use navy.' }))
  await ok(owner.post(url + '/tokens', { name: '--color-ink', type: 'color', value: '#111' }))
  const choices = await ok(owner.get(root + '/source/' + source.id))
  expect(choices.frames).toContainEqual({ name: 'Main', id: main.id, pageId: main.pageId })
  expect(JSON.stringify(choices)).not.toContain('html')
  const body = {
    ...publish,
    canvasId: source.id,
    selection: { pageIds: [main.pageId], frameIds: [main.id, next.id] },
    lesson: { id: 'intro', version: 2 },
    cover: 'data:image/png;base64,' + png,
  }
  const v1 = await ok(owner.post(root, body))
  expect(v1).toMatchObject({
    version: 1,
    canPublish: true,
    frames: ['Main', 'Next'],
    lesson: body.lesson,
    cover: body.cover,
  })
  expect(JSON.stringify(v1)).not.toContain(source.id)
  await ok(owner.patch(path, { html: '<p>Version two</p>' }))
  const v2 = await ok(owner.post(root, { ...body, id: v1.id }))
  expect(v2).toMatchObject({ id: v1.id, version: 2 })
  await ok(owner.delete(url))
  await server.settleWrites()
  await server.sql("DELETE FROM assets WHERE canvas_id = '" + source.id + "'")
  const input = { template: { id: v1.id, version: 1 }, requestId: 'retry', name: 'My project' }
  const launch = root + '/instantiate'
  const [first, retry] = await Promise.all([ok(owner.post(launch, input)), ok(owner.post(launch, input))])
  expect(first).toEqual(retry)
  expect((await owner.post(launch, { ...input, name: 'Mismatch' })).status).toBe(409)
  const copy = await ok(owner.get('/api/canvases/' + first.canvasId))
  expect(copy.frames).toHaveLength(2)
  expect(copy.pages[0].id).not.toBe(main.pageId)
  expect(copy.pages[0].startFrameId).toBe(copy.frames.find((f: { name: string }) => f.name === 'Main').id)
  expect(copy.frames.every((f: { pageId: string }) => f.pageId === copy.pages[0].id)).toBe(true)
  expect(copy.guidelines).toMatchObject([{ markdown: 'Use navy.' }])
  expect(copy.tokens).toMatchObject([{ name: '--color-ink' }])
  expect(copy.components[0].id).not.toBe(component.id)
  const html = copy.frames.find((f: { name: string }) => f.name === 'Main').html
  const target = copy.frames.find((f: { name: string }) => f.name === 'Next')
  expect(html).toContain('navigate:' + target.id)
  expect(html).toContain(copy.components[0].id)
  for (const secret of [source.id, other.id, next.id, main.id, component.id, 'import-key', 'Version two', css.url])
    expect(JSON.stringify(copy)).not.toContain(secret)
  const copiedCSS = await (await owner.get(new URL(html.match(/href="([^"]+\.css)"/)[1]).pathname)).text()
  expect(copiedCSS).not.toContain(image.url)
  const copiedImage = await owner.get(new URL(copiedCSS.match(/url\(([^)]+)\)/)![1]!).pathname)
  expect(Buffer.from(await copiedImage.arrayBuffer()).toString('base64')).toBe(png)
  expect((await student.get('/api/canvases/' + first.canvasId)).status).toBe(403)
  const second = await ok(owner.post(launch, { ...input, template: { id: v1.id, version: 2 }, requestId: 'new' }))
  expect(JSON.stringify(await ok(owner.get('/api/canvases/' + second.canvasId)))).toContain('Version two')
  expect((await student.post(launch, input)).status).toBe(404)
  expect((await owner.post(launch, { ...input, brand })).status).toBe(403)
  expect((await owner.post(launch, { ...input, template: { id: v1.id, version: 3 } })).status).toBe(404)
})

it('validates source ownership, selection, metadata, assets and pinned dependencies', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Canvas' }))
  const frame = await ok(owner.post('/api/canvases/' + source.id + '/frames', { name: 'Design' }))
  const body = { ...publish, canvasId: source.id }
  expect((await new Client(server).get(root)).status).toBe(401)
  expect((await student.get(root + '/source/' + source.id)).status).toBe(403)
  expect((await student.post(root, body)).status).toBe(403)
  expect((await owner.post(root, { ...body, visibility: 'platform' })).status).toBe(403)
  expect((await owner.post(root, { ...body, brand })).status).toBe(403)
  for (const invalid of [
    { selection: { pageIds: [frame.pageId], frameIds: ['foreign'] } },
    { description: '/api/private' },
    { description: 'Source ' + source.id },
    { lesson: { id: source.id, version: 1 } },
    { description: '{"apiKey": "do-not-publish"}' },
    { name: '/a/photo.png' },
    { description: 'Photo /a/asset' },
    { tags: ['https://tondo.test/a/image.png'] },
    { category: '/a/font.woff' },
    { category: 'https://private.internal/asset' },
    { cover: 'https://secret.test/cover' },
    { cover: 'data:image/svg+xml;base64,abc' },
    { cover: 'data:image/png;base64,iVBORw==' },
    { userId: 'forged' },
  ])
    expect((await owner.post(root, { ...body, ...invalid })).status).toBe(400)
  await ok(owner.patch('/api/frames/' + frame.id, { name: 'Private /a/asset.css' }))
  expect((await owner.post(root, body)).status).toBe(400)
  await ok(owner.patch('/api/frames/' + frame.id, { name: 'Valid' }))
  const pages = '/api/canvases/' + source.id + '/pages'
  const invalidPages = [{ ...source.pages[0], name: 'Page /a/secret.jpg' }]
  await ok(owner.put(pages, { expectedPages: source.pages, pages: invalidPages }))
  expect((await owner.post(root, body)).status).toBe(400)
  await ok(owner.put(pages, { expectedPages: invalidPages, pages: source.pages }))
  const foreign = await ok(student.post('/api/canvases', { name: 'Other' }))
  const file = await ok(
    student.req('/api/canvases/' + foreign.id + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'text/css' },
      body: 'p{color:red}',
    }),
  )
  await ok(owner.patch('/api/frames/' + frame.id, { html: '<link href="' + file.url + '">' }))
  expect((await owner.post(root, body)).status).toBe(400)
})

it('scopes organization versions to active members and keeps independent copies private', async () => {
  const ws = await ok(owner.post('/api/workspaces', { name: 'Class' }))
  const workspace = '/api/workspaces/' + ws.id
  const query = '?workspaceId=' + ws.id
  expect((await student.get(root + query)).status).toBe(403)
  await ok(owner.post(workspace + '/members', { email: 'templates-student@test.dev' }))
  const source = await ok(owner.post('/api/canvases', { name: 'Project', workspaceId: ws.id }))
  await ok(owner.post('/api/canvases/' + source.id + '/frames', { name: 'Page' }))
  const body = { ...publish, canvasId: source.id, visibility: 'organization' }
  expect((await owner.post(root, body)).status).toBe(403)
  const published = await ok(owner.post(root + query, body))
  const version = { id: published.id, version: 1 }
  const catalog = await ok(student.get(root + query))
  expect(catalog.scopes).toEqual(['personal'])
  expect(catalog.items).toMatchObject([{ ...version, canPublish: false }])
  expect(await ok(student.get(root + '/versions' + query))).toEqual({
    items: [{ ...version, name: body.name, visibility: 'organization' }],
  })
  expect((await ok(student.get(root))).items).toEqual([])
  expect((await owner.post(root + query, { ...body, id: published.id, visibility: 'personal' })).status).toBe(403)
  const own = await ok(student.post('/api/canvases', { name: 'Study', workspaceId: ws.id }))
  await ok(student.post('/api/canvases/' + own.id + '/frames', { name: 'Study' }))
  expect((await student.post(root + query, { ...body, canvasId: own.id })).status).toBe(403)
  const request = { template: version, requestId: 'lesson', name: 'Exercise' }
  const copy = await ok(student.post(root + '/instantiate' + query, request))
  expect((await owner.get('/api/canvases/' + copy.canvasId)).status).toBe(403)
  const me = await ok(student.get('/api/me'))
  await ok(owner.delete(workspace + '/members/' + me.id))
  expect((await student.post(root + '/instantiate' + query, request)).status).toBe(403)
})

it('rechecks platform administrator rights and restores a completed request after restart', async () => {
  const promote = (role: 'admin' | 'user') =>
    server.sql(`UPDATE "user" SET role = '${role}' WHERE email = 'templates-owner@test.dev'`)
  await promote('admin')
  const source = await ok(owner.post('/api/canvases', { name: 'Course project' }))
  await ok(owner.post('/api/canvases/' + source.id + '/frames', { name: 'Cover' }))
  const body = { ...publish, canvasId: source.id, visibility: 'platform' }
  const first = await ok(owner.post(root, body))
  await promote('user')
  const update = { ...body, id: first.id }
  expect((await owner.post(root, update)).status).toBe(403)
  const input = { template: { id: first.id, version: 1 }, requestId: 'course', name: 'Student project' }
  const launch = () => ok(student.post(root + '/instantiate', input))
  const copy = await launch()
  const data = server.dataDir
  await server.stop({ keepData: true })
  server = await startServer({}, data)
  expect(await launch()).toEqual(copy)
  expect((await ok(student.get('/api/canvases/' + copy.canvasId))).frames).toMatchObject([{ name: 'Cover' }])
  const another = await ok(owner.post(root + '/instantiate', input))
  expect(another).not.toEqual(copy)
  expect((await student.get('/api/canvases/' + another.canvasId)).status).toBe(403)
}, 60_000)
