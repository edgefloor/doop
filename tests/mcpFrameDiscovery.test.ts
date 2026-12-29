import sharp from 'sharp'
import * as thumbs from '../server/thumbs.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, expect, it, vi } from 'vitest'
import * as actorFrames from '../server/actorFrames.ts'
import { loadFrameHtml } from '../server/db/frameHtmlRows.ts'
import { unloadHtml } from '../server/frameHtml.ts'
import { buildMcpServer } from '../server/mcp.ts'
import * as propagation from '../server/propagation.ts'
import { listResidentFrames } from '../server/residentFrames.ts'
import { keepOutline } from '../server/storedText.ts'
import { store } from '../server/store.ts'
import type { Frame } from '../shared/types.ts'

vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/db/frameHtmlRows.ts', () => ({ loadFrameHtml: vi.fn() }))

const readHtml = vi.mocked(loadFrameHtml)
let client: Client

beforeEach(async () => {
  const frame = (id: string, name: string, pageId: string): Frame => ({
    id,
    name,
    pageId,
    canvasId: 'canvas',
    x: 0,
    y: 0,
    width: 640,
    height: 480,
    html: '',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'owner',
  })
  const frames = [
    frame('other', 'Plans', 'desktop'),
    frame('home', 'Welcome', 'mobile'),
    frame('basic', 'Plans basic', 'mobile'),
    frame('pro', 'Plans pro', 'mobile'),
    frame('last', 'Checkout', 'desktop'),
  ]
  frames.forEach(unloadHtml)
  store.init([
    {
      id: 'canvas',
      name: 'Subscription',
      ownerId: 'owner',
      linkAccess: 'view',
      createdAt: 0,
      updatedAt: 0,
      pages: [
        { id: 'desktop', name: 'Desktop' },
        { id: 'mobile', name: 'Mobile' },
      ],
      frames,
    },
  ])
  const trial = '<button data-tondo-id="trial1">Start trial</button>'
  readHtml
    .mockClear()
    .mockImplementation(async (ids) => new Map(ids.map((id) => [id, id === 'basic' ? '<p>Subscribe</p>' : trial])))

  const server = buildMcpServer('Viewer', 'viewer', 'openai-mcp')
  client = new Client({ name: 'discovery-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  return async () => {
    await client.close()
    await server.close()
  }
})

async function list(input: Record<string, unknown>) {
  const result = await client.callTool({ name: 'list_frames', arguments: { canvas_id: 'canvas', ...input } })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  expect(result.structuredContent).toBeUndefined()
  expect(result.content).toEqual([{ type: 'text', text: expect.any(String) }])
  const [{ text }] = result.content as [{ text: string }]
  expect(text).not.toContain('<button')
  return JSON.parse(text) as unknown
}

it('denies access to a private canvas before reading frame content', async ({ onTestFinished }) => {
  const load = vi.spyOn(store, 'loadPages')
  onTestFinished(() => load.mockRestore())
  delete store.getCanvas('canvas')!.linkAccess
  const result = await client.callTool({
    name: 'list_frames',
    arguments: { canvas_id: 'canvas', text: 'trial', previews: true },
  })
  expect(result).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: expect.stringContaining('no canvas with id canvas accessible') }],
  })
  expect(load).not.toHaveBeenCalled()
  expect(readHtml).not.toHaveBeenCalled()
})

it('lists frames by name and page for a viewer without loading HTML', async () => {
  const tool = (await client.listTools()).tools.find((entry) => entry.name === 'list_frames')
  expect(tool?.annotations?.readOnlyHint).toBe(true)
  expect(tool?.inputSchema.required).toEqual(['canvas_id'])
  const input = { query: 'PLANS', page_id: 'mobile', limit: 1 }
  expect(await list(input)).toEqual({
    frames: [{ number: 3, id: 'basic', name: 'Plans basic', pageId: 'mobile' }],
    next_offset: 1,
  })
  expect(await list({ ...input, offset: 1 })).toEqual({
    frames: [{ number: 4, id: 'pro', name: 'Plans pro', pageId: 'mobile' }],
    next_offset: null,
  })
  expect(readHtml).not.toHaveBeenCalled()
})

it('searches design text only in frames matching both the name and page', async () => {
  const input = { query: 'plans', page_id: 'mobile', text: 'trial', limit: 1 }
  expect(await list(input)).toMatchObject({ frames: [], next_offset: 1, incomplete: true })
  expect(readHtml).toHaveBeenCalledExactlyOnceWith(['basic'])
  expect(await list({ ...input, offset: 1 })).toMatchObject({
    frames: [
      {
        number: 4,
        id: 'pro',
        name: 'Plans pro',
        pageId: 'mobile',
        pageName: 'Mobile',
        matches: [{ snippet: expect.stringContaining('Start trial'), elementId: 'trial1' }],
        truncated: false,
      },
    ],
    next_offset: null,
    incomplete: false,
  })
  expect(readHtml.mock.calls.flatMap(([ids]) => ids)).toEqual(['basic', 'pro'])
})

it('uses available outlines to skip blank and oversized cold documents', async () => {
  const blank = { length: 0, colors: [], fonts: [], placed: new Map<string, number>() }
  keepOutline(store.getFrame('basic')!, blank)
  keepOutline(store.getFrame('pro')!, { ...blank, length: 150_000 })
  expect(await list({ query: 'plans', page_id: 'mobile', text: 'trial' })).toMatchObject({
    frames: [],
    next_offset: null,
    incomplete: true,
    skipped: [{ id: 'pro', reason: 'too large' }],
  })
  expect(readHtml).not.toHaveBeenCalled()
})

it('stops cold reads at the budget and resumes without reading earlier frames again', async () => {
  const large = '<!--' + 'a'.repeat(110_000) + '-->'
  readHtml.mockImplementation(async (ids) => new Map(ids.map((id) => [id, id === 'last' ? '<p>Trial</p>' : large])))
  expect(await list({ text: 'trial' })).toMatchObject({ frames: [], next_offset: 4, incomplete: true })
  expect(readHtml.mock.calls.flatMap(([ids]) => ids)).toEqual(['other', 'home', 'basic', 'pro'])
  readHtml.mockClear()
  expect(await list({ text: 'trial', offset: 4 })).toMatchObject({
    frames: [{ id: 'last', number: 5 }],
    next_offset: null,
    incomplete: false,
  })
  expect(readHtml).toHaveBeenCalledExactlyOnceWith(['last'])
})

it('does not report an empty search as definitive while the actor index is behind', async ({ onTestFinished }) => {
  const canvas = store.getCanvas('canvas')!
  const load = vi.spyOn(store, 'loadPages').mockResolvedValue(canvas)
  const streams = vi.spyOn(actorFrames, 'readActorStreams').mockResolvedValue({ revision: 42, streaming: [] })
  onTestFinished(() => {
    load.mockRestore()
    streams.mockRestore()
    delete canvas.frameStore
  })
  canvas.frameStore = 'actor'
  await expect(listResidentFrames(canvas, { query: 'new frame', text: 'trial' })).rejects.toThrow('Restart the search')
  expect(streams).toHaveBeenCalledWith(canvas.id, [])
  expect(readHtml).not.toHaveBeenCalled()
})

it('matches copy inside a component after loading its stored reference alone', async () => {
  const { blankComponent } = await import('../shared/framePipeline.ts')
  const button = blankComponent(() => 'cbutton001', { name: 'Button', by: 'owner', now: 1 })
  store.getCanvas('canvas')!.components = [
    { ...button, rev: 1, template: '<button data-tondo-part="root">Start Free Trial</button>' },
  ]
  readHtml.mockResolvedValue(new Map([['pro', '<tondo-use component="cbutton001" id="abc123"></tondo-use>']]))
  expect(await list({ query: 'plans pro', text: 'free trial' })).toMatchObject({
    frames: [{ id: 'pro', matches: [{ snippet: 'Start Free Trial' }] }],
    incomplete: false,
  })
  expect(readHtml).toHaveBeenCalledExactlyOnceWith(['pro'])
})

it('stops after learning that a cold document is oversized and advances past it', async () => {
  readHtml.mockResolvedValueOnce(new Map([['other', 'x'.repeat(150_000)]]))
  expect(await list({ text: 'trial' })).toMatchObject({
    frames: [],
    scanned: 0,
    skipped: [{ id: 'other', reason: 'too large' }],
    next_offset: 1,
    incomplete: true,
  })
  expect(readHtml).toHaveBeenCalledExactlyOnceWith(['other'])
  expect(await list({ text: 'trial', offset: 1, limit: 1 })).toMatchObject({ frames: [{ id: 'home' }], next_offset: 2 })
})

it('asks for a fresh search when a frame moves during the read', async () => {
  readHtml.mockImplementationOnce(async () => {
    store.getFrame('basic')!.pageId = 'desktop'
    return new Map([['basic', '<p>Trial</p>']])
  })
  const result = await client.callTool({
    name: 'list_frames',
    arguments: { canvas_id: 'canvas', query: 'plans', page_id: 'mobile', text: 'trial', limit: 1 },
  })
  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Restart the search') }] })
})

it('reports pending component work even when its last frame is already in flight', async ({ onTestFinished }) => {
  const { blankComponent } = await import('../shared/framePipeline.ts')
  const button = blankComponent(() => 'cbutton001', { name: 'Button', by: 'owner', now: 1 })
  store.getCanvas('canvas')!.components = [button]
  const pending = vi
    .spyOn(propagation, 'isPending')
    .mockImplementation((_canvas, task, id) => task === 'propagate' && id === button.id)
  onTestFinished(() => pending.mockRestore())
  expect(await list({ query: 'plans basic', text: 'trial' })).toMatchObject({
    frames: [],
    next_offset: null,
    settling: true,
    incomplete: true,
  })
})

const swatch = (background: string) =>
  sharp({ create: { width: 120, height: 80, channels: 3, background } })
    .png()
    .toBuffer()

it('maps filtered live previews to their canvas numbers and never uses the dashboard thumbnail', async ({
  onTestFinished,
}) => {
  const render = vi.spyOn(thumbs, 'render').mockImplementation((frame) => swatch(frame.id === 'home' ? 'red' : 'blue'))
  onTestFinished(() => render.mockRestore())
  const result = await client.callTool({
    name: 'list_frames',
    arguments: { canvas_id: 'canvas', page_id: 'mobile', text: 'trial', previews: true },
  })
  expect(result.isError).toBeFalsy()
  expect(render.mock.calls.map(([frame, , purpose]) => [frame.id, purpose])).toEqual([
    ['home', 512],
    ['pro', 512],
  ])
  const [listing, sheet] = result.content as [{ text: string }, { type: string; mimeType: string; data: string }]
  expect(JSON.parse(listing.text)).toMatchObject({
    next_offset: null,
    incomplete: false,
    frames: [
      {
        number: 2,
        id: 'home',
        pageName: 'Mobile',
        x: 0,
        y: 0,
        width: 640,
        height: 480,
        updatedAt: new Date(0).toISOString(),
      },
      { number: 4, id: 'pro', matches: [{ elementId: 'trial1' }] },
    ],
  })
  expect(sheet).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })
  const { data, info } = await sharp(Buffer.from(sheet.data, 'base64')).raw().toBuffer({ resolveWithObject: true })
  const pixel = (x: number) => (Math.floor(info.height / 2) * info.width + Math.floor(x)) * info.channels
  expect(data[pixel(info.width / 4)]).toBeGreaterThan(240)
  expect(data[pixel((3 * info.width) / 4) + 2]).toBeGreaterThan(240)
})

it('bounds preview work, resumes by offset and drops a sheet if any frame changed', async ({ onTestFinished }) => {
  const canvas = store.getCanvas('canvas')!
  canvas.frames[0]!.html = ''
  for (let i = 0; i < 5; i++) canvas.frames.push({ ...canvas.frames[0]!, id: 'extra' + i, name: 'Extra', html: '' })
  const render = vi.spyOn(thumbs, 'render').mockImplementation(() => swatch('red'))
  onTestFinished(() => render.mockRestore())
  const first = await listResidentFrames(canvas, { previews: true, limit: 50 })
  expect(first).toMatchObject({
    reviewHints: [expect.stringContaining('uniform'), expect.stringContaining('nearly identical')],
  })
  expect(first.next_offset).toBe(6)
  expect(render).toHaveBeenCalledTimes(6)
  const next = await listResidentFrames(canvas, { previews: true, offset: first.next_offset! })
  expect(next.frames.map((f) => f.number)).toEqual([7, 8, 9, 10])
  render.mockImplementationOnce(async (frame) => {
    frame.updatedAt++
    return swatch('blue')
  })
  await expect(listResidentFrames(canvas, { previews: true, limit: 1 })).rejects.toThrow('Restart the search')
})

it('stops previewing further frames after cancellation', async ({ onTestFinished }) => {
  const abort = new AbortController()
  const render = vi.spyOn(thumbs, 'render').mockImplementation(() => {
    abort.abort()
    return swatch('red')
  })
  onTestFinished(() => render.mockRestore())
  await expect(listResidentFrames(store.getCanvas('canvas')!, { previews: true }, abort.signal)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(render).toHaveBeenCalledTimes(1)
})
