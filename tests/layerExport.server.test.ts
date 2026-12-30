import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import type { Canvas, Frame } from '../shared/types'
import { Client, sharedServer, type Server } from './harness.ts'

/** `/i/<frameId>.png?element=` / `?selector=`: the URL export_layer hands out. */

const HTML = `<!doctype html><html><body style="margin:0">
  <div data-tondo-id="logo01" style="position:absolute;left:20px;top:10px;width:64px;height:32px;background:#e11"></div>
  <p class="tagline" style="position:absolute;left:0;top:100px;margin:0;width:150px;height:24px;background:#11e"></p>
</body></html>`

let owner: Client
let server: Server
let frame: Frame

beforeAll(async () => {
  server = await sharedServer()
  owner = new Client(server)
  await owner.signUp('layers@test.dev', 'Layer Owner')
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Layers' })).json()
  frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Header', html: HTML, width: 300, height: 200 })
  ).json()
}, 60_000)

afterAll(() => server?.stop())

const image = (query: string) => fetch(`http://127.0.0.1:${server.port}/i/${frame.id}.png?${query}`)

it('refuses a malformed layer name before rendering', async () => {
  expect((await image('element=NOT-AN-ID')).status).toBe(400)
  expect((await image('selector=')).status).toBe(400)
})

describe.skipIf(!findBrowserPath())('with a renderer', () => {
  it('renders stage artwork above 1x without changing its layout viewport', async () => {
    const result = await owner.get(`/i/${frame.id}.jpg?preview=stage&edge=1024`)
    expect(result.status).toBe(200)
    const img = sharp(Buffer.from(await result.arrayBuffer()))
    expect(await img.metadata()).toMatchObject({ width: 900, height: 600 })
    const pixel = await img.extract({ left: 156, top: 78, width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(220)
    expect(pixel[1]).toBeLessThan(30)
  }, 60000)

  it('serves an uncropped stage thumbnail with a bounded long edge', async () => {
    const tall: Frame = await (
      await owner.post(`/api/canvases/${frame.canvasId}/frames`, {
        name: 'Tall',
        html: '<body style="margin:0;background:#fff"><footer style="position:fixed;bottom:0;background:#f00;height:200px;width:100%"></footer>',
        width: 500,
        height: 2000,
      })
    ).json()
    const url = `/i/${tall.id}.jpg?preview=stage&edge=`
    expect((await owner.get(url + '8192')).status).toBe(400)
    const result = await owner.get(url + '256')
    expect(result.status).toBe(200)
    const img = sharp(Buffer.from(await result.arrayBuffer()))
    expect(await img.metadata()).toMatchObject({ width: 64, height: 256 })
    const pixel = await img.extract({ left: 32, top: 245, width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(220)
    expect(pixel[1]).toBeLessThan(30)
  }, 60000)

  it('serves the same turned image publicly and from the editor, keeping layer crops local', async () => {
    const turned: Frame = await (
      await owner.post(`/api/canvases/${frame.canvasId}/frames`, {
        name: 'Turn',
        html: HTML,
        width: 300,
        height: 200,
        rotation: 90,
      })
    ).json()
    expect(turned.rotation).toBe(90)
    for (const url of [`/i/${turned.id}.png?scale=1`, `/api/frames/${turned.id}/screenshot.png`]) {
      const response = await owner.get(url)
      expect(response.status).toBe(200)
      const image = sharp(Buffer.from(await response.arrayBuffer()))
      expect(await image.metadata()).toMatchObject({ width: 200, height: 300 })
      // Centre of the red rectangle at (52,26), turned clockwise.
      const color = await image.extract({ left: 174, top: 52, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
      expect([...color]).toEqual([238, 17, 17])
    }
    const source = await owner.get(`/i/${turned.id}.png?scale=1&download&unrotated`)
    expect(await sharp(Buffer.from(await source.arrayBuffer())).metadata()).toMatchObject({ width: 300, height: 200 })
    const part = await owner.get(`/i/${turned.id}.png?scale=1&element=logo01`)
    expect(await sharp(Buffer.from(await part.arrayBuffer())).metadata()).toMatchObject({ width: 64, height: 32 })
  }, 60000)

  it('serves the layer cut from the frame, by id or by selector', async () => {
    const byId = await image('scale=2&element=logo01')
    expect(byId.status).toBe(200)
    const png = Buffer.from(await byId.arrayBuffer())
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128, 64])

    const bySelector = await image(`scale=1&selector=${encodeURIComponent('p.tagline')}&download`)
    expect(bySelector.status).toBe(200)
    expect(bySelector.headers.get('content-disposition')).toMatch(/Header layer\.png/)
    const tagline = Buffer.from(await bySelector.arrayBuffer())
    expect([tagline.readUInt32BE(16), tagline.readUInt32BE(20)]).toEqual([150, 24])
  }, 60_000)

  it('answers 404 for a layer that is not there', async () => {
    expect((await image('element=zzzzzz')).status).toBe(404)
  }, 60_000)
})
