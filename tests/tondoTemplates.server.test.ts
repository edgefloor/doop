import { afterAll, beforeAll, expect, it } from 'vitest'
import { compactDocument, contextOfDefs } from '../shared/componentEngine.ts'
import type { Canvas } from '../shared/types.ts'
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
  await ok(owner.post(url + '/components', { name: 'Icon', html: '<span>+</span>', autoProps: false }))
  const { component } = await ok(
    owner.post(url + '/components', {
      name: 'Badge',
      html: '<div data-figma-component="import-key"><tondo-use component="Icon"></tondo-use>Save</div>',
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
  expect(choices.frames).toContainEqual({
    name: 'Main',
    id: main.id,
    pageId: main.pageId,
    width: main.width,
    height: main.height,
  })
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
  const review = await ok(owner.get(`${root}/${v1.id}/1/preview`))
  const copyFrame = async (index: number) => {
    const selection = { pageIds: [review.pages[0].id], frameIds: [review.frames[index].id] }
    const result = await ok(owner.post(launch, { ...input, requestId: 'frame-' + index, selection }))
    return ok(owner.get('/api/canvases/' + result.canvasId))
  }
  const mainOnly = await copyFrame(0)
  expect(mainOnly.frames).toMatchObject([{ name: 'Main' }])
  expect(mainOnly.components.map((def: { name: string }) => def.name).sort()).toEqual(['Badge', 'Icon'])
  for (const def of mainOnly.components) expect(mainOnly.frames[0].html).toContain(def.id)
  expect(mainOnly.frames[0].html).not.toContain('navigate:')
  expect(mainOnly.components[0].id).not.toBe(copy.components[0].id)
  expect(await server.sql(`SELECT ext FROM assets WHERE canvas_id = '${mainOnly.id}' ORDER BY ext`)).toEqual([
    { ext: 'css' },
    { ext: 'png' },
  ])
  const nextOnly = await copyFrame(1)
  expect(nextOnly.frames).toMatchObject([{ name: 'Next' }])
  expect(nextOnly.pages[0].startFrameId).toBeUndefined()
  expect(nextOnly.components ?? []).toEqual([])
  expect(await server.sql(`SELECT ext FROM assets WHERE canvas_id = '${nextOnly.id}'`)).toEqual([])

  const second = await ok(owner.post(launch, { ...input, template: { id: v1.id, version: 2 }, requestId: 'new' }))
  expect(JSON.stringify(await ok(owner.get('/api/canvases/' + second.canvasId)))).toContain('Version two')
  expect((await student.post(launch, input)).status).toBe(404)
  expect((await owner.post(launch, { ...input, brand })).status).toBe(403)
  expect((await owner.post(launch, { ...input, template: { id: v1.id, version: 3 } })).status).toBe(404)
})

async function component(url: string, name: string, html: string) {
  const result = await ok(owner.post(url + '/components', { name, html, autoProps: false }))
  return result.component.id as string
}

async function publishAndCopyFrame(canvasId: string, frame: { id: string; pageId: string; name: string }) {
  const body = { ...publish, canvasId }
  const { id } = await ok(owner.post(root, body))
  const selection = { pageIds: [frame.pageId], frameIds: [frame.id] }
  await ok(owner.post(root, { ...body, id, selection }))
  await server.settleWrites()
  const [full, selected] = await server.sql(
    `SELECT design, files FROM tondo_template_versions WHERE id = '${id}' ORDER BY version`,
  )
  const design = full!.design as Canvas
  const published = design.frames.find((item) => item.name === frame.name)!
  const result = await ok(
    owner.post(root + '/instantiate', {
      template: { id, version: 1 },
      requestId: id,
      name: 'Selected frame',
      selection: { pageIds: [published.pageId], frameIds: [published.id] },
    }),
  )
  const copy: Canvas = await ok(owner.get('/api/canvases/' + result.canvasId))
  expect(copy.frames).toMatchObject([{ name: frame.name }])
  return {
    design,
    published,
    files: full!.files,
    selected: selected!.design as Canvas,
    selectedFiles: selected!.files,
    copy,
  }
}

async function privatePricing(url: string) {
  const image = await ok(
    owner.req(url + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from(png, 'base64'),
    }),
  )
  await component(url, 'Rate', `<span>Internal rate<img src="${image.url}"></span>`)
  await component(url, 'Pricing', '<section><tondo-use component="Rate"></tondo-use></section>')
}

async function revealPart(copy: Canvas): Promise<string> {
  // Edit only the hidden flag in the copy’s own compact reference.
  const frame = copy.frames[0]!
  const reference = compactDocument(
    frame.html,
    contextOfDefs(() => copy.components!),
  )
  expect(reference).toContain('<tondo-use')
  const html = reference.replace('&quot;hidden&quot;:true', '&quot;hidden&quot;:false')
  expect(html).not.toBe(reference)
  await ok(owner.patch('/api/frames/' + frame.id, { html }))
  const edited = await ok(owner.get('/api/canvases/' + copy.id))
  return edited.frames[0].html
}

it('keeps the reviewed subset private when an excluded main is deleted before publishing', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Plans' }))
  const url = '/api/canvases/' + source.id
  const image = await ok(
    owner.req(url + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from(png, 'base64'),
    }),
  )
  const frame = await ok(owner.post(url + '/frames', { name: 'Public', html: '<div>Coming soon</div>' }))
  const draft = await ok(
    owner.post(url + '/frames', {
      name: 'Draft',
      html: `<div data-tondo-id="tagone">Internal rate<img src="${image.url}"></div>`,
    }),
  )
  await ok(owner.post(url + '/components', { name: 'Pricing', frameId: draft.id, element: 'tagone' }))
  expect((await owner.post(url + '/members', { email: 'templates-student@test.dev' })).status).toBe(200)
  const reviewed = await ok(owner.get(root + '/source/' + source.id))
  expect(reviewed.pages).toHaveLength(1)
  expect(reviewed.frames).toHaveLength(2)
  const selection = { pageIds: [frame.pageId], frameIds: [frame.id] }
  expect((await student.delete('/api/frames/' + draft.id)).status).toBe(200)

  const body = { ...publish, canvasId: source.id }
  const { id } = await ok(owner.post(root, { ...body, selection }))
  // The main is gone, but the definition and its file still exist in the full canvas.
  const allReviewed = { ...body, id, selection: { ...selection, wholeCanvas: true } }
  await ok(owner.post(root, allReviewed))
  // A new, unseen frame also makes that same full selection a subset.
  await ok(owner.post(url + '/frames', { name: 'New draft' }))
  await ok(owner.post(root, allReviewed))
  await server.settleWrites()
  const [selected, full, stale] = await server.sql(
    `SELECT design, files FROM tondo_template_versions WHERE id = '${id}' ORDER BY version`,
  )
  expect((full!.design as Canvas).components).toMatchObject([{ name: 'Pricing' }])
  expect(full!.files).toMatchObject([{ ext: 'png' }])
  const result = await ok(
    owner.post(root + '/instantiate', { template: { id, version: 1 }, requestId: id, name: 'Public only' }),
  )
  const copy: Canvas = await ok(owner.get('/api/canvases/' + result.canvasId))
  for (const canvas of [selected!.design as Canvas, stale!.design as Canvas, copy]) {
    expect(canvas.frames).toMatchObject([{ name: 'Public' }])
    expect.soft(canvas.components ?? []).toEqual([])
    expect.soft(JSON.stringify(canvas)).not.toContain('Internal rate')
  }
  expect.soft(selected!.files).toEqual([])
  expect.soft(stale!.files).toEqual([])
  expect(await server.sql(`SELECT ext FROM assets WHERE canvas_id = '${copy.id}'`)).toEqual([])
})

it('keeps private definitions and assets out of selections with unrelated HTML attributes', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Plans' }))
  const url = '/api/canvases/' + source.id
  await privatePricing(url)
  await ok(owner.post(url + '/frames', { name: 'Draft', html: '<tondo-use component="Pricing"></tondo-use>' }))
  const frame = await ok(
    owner.post(url + '/frames', {
      name: 'Public',
      html: `<div component="pricing" overrides='{"label":{"swap":"Rate"}}'>Coming soon</div>
        <!-- <tondo-use component="Pricing"></tondo-use> -->
        <code title='Example: <tondo-use component="Rate"></tondo-use>'>Usage</code>`,
    }),
  )
  const { design, files, selected, selectedFiles, copy } = await publishAndCopyFrame(source.id, frame)
  expect(design.components).toHaveLength(2)
  expect(files).toMatchObject([{ ext: 'png' }])
  for (const canvas of [selected, copy]) {
    expect(canvas.frames[0]!.html).toContain('component="pricing"')
    expect.soft(canvas.components ?? []).toEqual([])
    expect.soft(JSON.stringify(canvas)).not.toContain('Internal rate')
  }
  expect.soft(selectedFiles).toEqual([])
  expect(await server.sql(`SELECT ext FROM assets WHERE canvas_id = '${copy.id}'`)).toEqual([])
})

it('preserves a hidden nested swap and its dependencies when publishing or copying one frame', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Cards' }))
  const url = '/api/canvases/' + source.id
  await component(url, 'Icon', '<i>Default</i>')
  await component(url, 'Star', '<b>Gold star</b>')
  const award = await component(url, 'Award', '<strong><tondo-use component="Star"></tondo-use></strong>')
  const seal = await component(
    url,
    'Seal',
    '<span><tondo-use data-tondo-part="glyph" component="Icon"></tondo-use></span>',
  )
  await component(url, 'Card', '<article><tondo-use data-tondo-part="mark" component="Icon"></tondo-use></article>')
  const overrides = { mark: { hidden: true, swap: seal, use: { parts: { glyph: { swap: award } } } } }
  const frame = await ok(
    owner.post(url + '/frames', {
      name: 'Profile',
      html: `<tondo-use component="Card" overrides='${JSON.stringify(overrides)}'></tondo-use>`,
    }),
  )
  await ok(owner.post(url + '/frames', { name: 'Other' }))
  const { design, published, selected, copy } = await publishAndCopyFrame(source.id, frame)
  for (const canvas of [design, copy, selected]) {
    const html = canvas.frames.find((item) => item.name === published.name)!.html
    const definitions = new Map(canvas.components?.map((def) => [def.name, def.id]))
    expect([...definitions.keys()].sort()).toEqual(['Award', 'Card', 'Icon', 'Seal', 'Star'])
    expect(html).toContain('data-tondo-overrides=')
    for (const [name, original] of [
      ['Seal', seal],
      ['Award', award],
    ] as const) {
      const swapped = definitions.get(name)!
      expect(swapped).not.toBe(original)
      expect(html).toContain(`&quot;swap&quot;:&quot;${swapped}&quot;`)
      expect(html).not.toContain(`data-tondo-instance="${swapped}"`)
    }
    expect(html).not.toContain('<tondo-use')
  }
  const revealed = await revealPart(copy)
  expect(revealed).toContain('Gold star')
  expect(revealed).not.toContain('Default')
})

it('follows only the compact uses that can render when hidden HTML is revealed', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Details' }))
  const url = '/api/canvases/' + source.id
  await privatePricing(url)
  await component(url, 'Badge', '<em>Member</em>')
  await component(url, 'Star', '<i>Gold star</i>')
  await component(url, 'Award', '<strong><tondo-use component="Star"></tondo-use></strong>')
  await component(url, 'Label', '<small>Winner</small>')
  await component(url, 'Row', '<div><span data-tondo-slot="name"></span></div>')
  await component(url, 'Panel', '<article><div data-tondo-part="details"></div></article>')
  const html = [
    '<tondo-use component="Badge"><tondo-use component="Pricing"></tondo-use></tondo-use>',
    '<tondo-use component=Award/>',
    '<tondo-use component="Row"><template slot="name"><tondo-use component="Label"></tondo-use></template></tondo-use>',
  ].join('')
  const overrides = JSON.stringify({ details: { hidden: true, html } })
  const frame = await ok(
    owner.post(url + '/frames', {
      name: 'Summary',
      html: `<tondo-use component="Panel" overrides='${overrides}'></tondo-use>`,
    }),
  )
  const { selected, selectedFiles, copy } = await publishAndCopyFrame(source.id, frame)
  expect(selectedFiles).toEqual([])
  expect(await server.sql(`SELECT ext FROM assets WHERE canvas_id = '${copy.id}'`)).toEqual([])
  for (const canvas of [selected, copy]) {
    expect
      .soft(canvas.components?.map((def) => def.name).sort())
      .toEqual(['Award', 'Badge', 'Label', 'Panel', 'Row', 'Star'])
    expect.soft(JSON.stringify(canvas)).not.toContain('Internal rate')
  }
  const revealed = await revealPart(copy)
  for (const text of ['Member', 'Gold star', 'Winner']) expect(revealed).toContain(text)
  expect(revealed).not.toContain('Internal rate')
})

it('previews only published metadata and copies reviewed pages and frames from that exact version', async () => {
  const source = await ok(owner.post('/api/canvases', { name: 'Review' }))
  const url = '/api/canvases/' + source.id
  const other = { id: 'alternate', name: 'Alternate' }
  await ok(owner.put(url + '/pages', { expectedPages: source.pages, pages: [...source.pages, other] }))
  const start = await ok(owner.post(url + '/frames', { name: 'Start', width: 640, height: 480 }))
  const end = await ok(owner.post(url + '/frames', { name: 'End', hidden: true, locked: true }))
  const omit = await ok(owner.post(url + '/frames', { name: 'Omit', pageId: other.id }))
  await ok(
    owner.patch('/api/frames/' + start.id, {
      html: `<button data-tondo-action="navigate:${end.id}">Go</button><div data-tondo-action="overlay:${omit.id}"></div>`,
    }),
  )
  for (const pageId of [start.pageId, other.id]) {
    const id = pageId === other.id ? 'removed' : 'kept'
    await ok(owner.put(url + '/guides/' + id, { id, pageId, axis: 'v', at: 10 }))
  }
  const body = { ...publish, canvasId: source.id }
  const { id } = await ok(owner.post(root, body))
  await ok(owner.patch('/api/frames/' + start.id, { name: 'Revised' }))
  await ok(owner.post(root, { ...body, id }))
  const preview = (version: string) => `${root}/${id}/${version}/preview`
  expect((await new Client(server).get(preview('1'))).status).toBe(401)
  expect((await student.get(preview('1'))).status).toBe(404)
  expect((await owner.get(preview('3'))).status).toBe(404)
  for (const invalid of ['0', '1.2', '1junk', '2147483648'])
    expect((await owner.get(preview(invalid))).status).toBe(400)

  const response = await owner.get(preview('1'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const review = await response.json()
  const [page, alternate] = review.pages
  const [first, last, excluded] = review.frames
  expect(review).toEqual({
    canCopy: true,
    pages: [
      { id: expect.any(String), name: source.pages[0].name },
      { id: expect.any(String), name: other.name },
    ],
    frames: [
      { id: expect.any(String), pageId: page.id, name: 'Start', width: 640, height: 480 },
      {
        id: expect.any(String),
        pageId: page.id,
        name: 'End',
        width: end.width,
        height: end.height,
        hidden: true,
        locked: true,
      },
      { id: expect.any(String), pageId: alternate.id, name: 'Omit', width: omit.width, height: omit.height },
    ],
  })
  for (const raw of [source.id, start.pageId, other.id, start.id, end.id, omit.id])
    expect(JSON.stringify(review)).not.toContain(raw)
  const revised = await ok(owner.get(preview('2')))
  expect(revised.frames[0].name).toBe('Revised')
  const input = { template: { id, version: 1 }, requestId: 'review', name: 'Reviewed' }
  const launch = root + '/instantiate'
  const selection = { pageIds: [page.id], frameIds: [first.id, last.id] }
  for (const invalid of [
    { ...selection, pageIds: [] },
    { ...selection, frameIds: [] },
    { ...selection, pageIds: [page.id, 'foreign'] },
    { ...selection, frameIds: [first.id, first.id] },
    { ...selection, frameIds: [excluded.id] },
    { ...selection, frameIds: [start.id] },
    { ...selection, frameIds: [revised.frames[0].id] },
    { ...selection, html: '<div></div>' },
  ])
    expect((await owner.post(launch, { ...input, selection: invalid })).status).toBe(400)
  const request = { ...input, selection }
  const result = await ok(owner.post(launch, request))
  expect(await ok(owner.post(launch, request))).toEqual(result)
  const reordered = { ...selection, frameIds: [last.id, first.id] }
  expect(await ok(owner.post(launch, { ...request, selection: reordered }))).toEqual(result)
  const changed = { ...selection, frameIds: [last.id] }
  expect((await owner.post(launch, { ...request, selection: changed })).status).toBe(409)
  expect((await owner.post(launch, input)).status).toBe(409)
  const copy = await ok(owner.get('/api/canvases/' + result.canvasId))
  expect(copy.pages).toMatchObject([{ name: page.name }])
  expect(copy.guides).toMatchObject([{ pageId: copy.pages[0].id }])
  expect(copy.frames).toMatchObject([{ name: 'Start' }, { name: 'End', hidden: true, locked: true }])
  expect(copy.frames[0].html).toContain('navigate:' + copy.frames[1].id)
  expect(copy.frames[0].html).not.toContain('overlay:')
  for (const published of [page, alternate, first, last, excluded])
    expect(JSON.stringify(copy)).not.toContain(published.id)
  expect(await ok(owner.get(preview('1')))).toEqual(review)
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
  const preview = `${root}/${published.id}/1/preview`
  expect((await student.get(preview)).status).toBe(404)
  expect((await ok(student.get(preview + query))).canCopy).toBe(true)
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
  await ok(owner.patch(workspace, { personalCanvases: 'off' }))
  expect((await ok(student.get(preview + query))).canCopy).toBe(false)
  expect((await student.post(root + '/instantiate' + query, { ...request, requestId: 'blocked' })).status).toBe(403)
  await ok(owner.patch(workspace, { personalCanvases: 'allowed' }))
  const me = await ok(student.get('/api/me'))
  await ok(owner.delete(workspace + '/members/' + me.id))
  expect((await student.get(preview + query)).status).toBe(403)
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
