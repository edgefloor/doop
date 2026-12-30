import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'
import { findBrowserPath, inspectFrame, type FrameInspection } from '../server/screenshot.ts'
import { store } from '../server/store.ts'
import type { Frame } from '../shared/types.ts'

/* access reads from the server's memory: there is no database here */
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveActivity: () => {},
  saveFrameVersion: () => {},
  saveComponent: () => {},
}))

/** inspect_frame: the rendered frame as data, with the visible faults a reviewer would flag. */

/* the frames' canvas in memory, as the entry point that renders them opens it */
store.init([{ id: 'inspect-canvas', name: 'Inspect', createdAt: 0, updatedAt: 0, frames: [] }])

const frame = (body: string, size = { width: 400, height: 300 }): Frame => ({
  id: 'inspected',
  canvasId: 'inspect-canvas',
  name: 'Screen',
  html: `<!doctype html><html><body style="margin:0;font:16px sans-serif">${body}</body></html>`,
  x: 0,
  y: 0,
  ...size,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'alice',
})

const FAULTY_LAYOUT = `
  <p class="wide" style="position:absolute;left:300px;top:10px;width:200px;margin:0">Runs off the side</p>
  <div class="pill" style="position:absolute;left:10px;top:60px;width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A label far too long for its pill</div>
  <h2 class="title" style="position:absolute;left:10px;top:120px;margin:0;font-size:24px">Arrivals</h2>
  <span class="badge" style="position:absolute;left:30px;top:125px">12:40</span>
`

const COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" fill="teal"/></svg>',
)}`
const FAILED = 'data:image/png,private-image-token'

const CLEAN = frame(`
  <div class="card" style="position:absolute;left:20px;top:20px;width:200px;height:160px;border-radius:16px;overflow:hidden">
    <img src="${COVER}" style="display:block;width:300px;height:220px;object-fit:cover">
  </div>
  <p class="caption" style="position:absolute;left:20px;top:200px;margin:0">One clean line</p>
`)

const BROKEN = frame(`
  <img data-tondo-id="hero01" alt="Lookbook" src="${FAILED}" style="position:absolute;left:20px;top:10px;width:340px;height:140px">
  <img id="empty" src="" style="position:absolute;left:20px;top:170px;width:160px;height:120px">
  <img id="missing" style="position:absolute;left:200px;top:170px;width:160px;height:120px">
`)

describe.skipIf(!findBrowserPath())('inspectFrame', () => {
  it('measures fixed content against the full frame height on long pages', async () => {
    const tall = frame('<footer style="position:fixed;bottom:0;height:50px">Contact</footer>', {
      width: 390,
      height: 8000,
    })
    const { elements } = await inspectFrame(tall, { selectors: ['footer'] })
    expect(elements).toMatchObject([{ rect: { y: 7950 } }])
  }, 30_000)

  it('reports text past the edge, cut off by its box, and overlapping', async () => {
    const { problems, problemCount } = await inspectFrame(frame(FAULTY_LAYOUT))
    const byType = (type: string) => problems.filter((p) => p.type === type)
    expect(byType('off-frame')).toEqual([
      expect.objectContaining({ text: 'Runs off the side', detail: expect.stringContaining('past the right edge') }),
    ])
    expect(byType('clipped')).toEqual([
      expect.objectContaining({ selector: expect.stringContaining('div'), detail: 'text cut off with an ellipsis' }),
    ])
    expect(byType('overlap')).toEqual([
      expect.objectContaining({ text: 'Arrivals', detail: expect.stringContaining('"12:40"') }),
    ])
    expect(problemCount).toBe(3)
  }, 30_000)

  it('leaves a clean frame alone, an image a rounded card crops included', async () => {
    expect((await inspectFrame(CLEAN)).problems).toEqual([])
  }, 30_000)

  it('locates failed, empty and missing images without exposing their sources', async () => {
    const inspection = await inspectFrame(BROKEN)
    expect(inspection.problemCount).toBe(3)
    expect(inspection.problems).toMatchObject([
      { type: 'broken-image', selector: '[data-tondo-id="hero01"]', detail: expect.stringContaining('failed to load') },
      { type: 'broken-image', selector: '#empty', detail: expect.stringContaining('Set src') },
      { type: 'broken-image', selector: '#missing', detail: expect.stringContaining('Set src') },
    ])
    expect(JSON.stringify(inspection)).not.toContain('private-image-token')
    const hero = inspection.problems[0]!
    expect(hero.rect).toEqual({ x: 20, y: 10, width: 340, height: 140 })
    const { elements } = await inspectFrame(BROKEN, { selectors: [hero.selector] })
    expect(elements).toMatchObject([{ matched: hero.selector, tag: 'img', text: 'Lookbook', rect: hero.rect }])
  }, 30_000)

  it('skips hidden, tiny, offscreen, fully clipped and deferred images', async () => {
    const images = frame(`
      <style>img { display:block; width:160px; height:120px }</style>
      <img src="${FAILED}" style="display:none">
      <img src="${FAILED}" style="visibility:hidden">
      <div style="opacity:0"><img src="${FAILED}"></div>
      <div style="content-visibility:hidden"><img src="${FAILED}"></div>
      <img src="${FAILED}" style="width:4px;height:4px">
      <img src="${FAILED}" style="position:absolute;left:420px;top:0">
      <img src="${FAILED}" style="position:absolute;left:396px;top:0">
      <div style="position:absolute;left:180px;top:0;width:20px;height:100px;overflow:hidden">
        <img src="${FAILED}" style="margin-left:30px">
      </div>
      <img data-src="${COVER}" style="position:absolute;left:180px;top:140px">
    `)
    const { problems } = await inspectFrame(images)
    expect(problems.filter((p) => p.type === 'broken-image')).toEqual([])
  }, 30_000)

  it('uses the rendered source and leaves pending lazy images alone in tall frames', async () => {
    const images = frame(
      `
      <style>img { display:block; width:160px; height:120px }</style>
      <img srcset="${COVER} 1x">
      <img style="content:url('${COVER}')">
      <img style="background-image:url('${COVER}')">
      <img src="${FAILED}" onerror="this.onerror=null;this.src='${COVER}'">
      <picture><source media="(min-width:800px)" srcset="${COVER}"><img></picture>
      <picture><source srcset="${COVER}"><img src="${FAILED}"></picture>
      <picture><source srcset="${FAILED}"><img id="chosen" src="${COVER}"></picture>
      <img id="footer" loading="lazy" src="data:image/png,broken" style="position:absolute;top:8000px">
      <div style="overflow:auto;height:200px">
        <div style="height:8000px"></div>
        <img id="deferred" loading="lazy" src="data:image/png,offscreen">
      </div>
    `,
      { width: 400, height: 8400 },
    )
    const { problems } = await inspectFrame(images)
    expect(problems).toMatchObject([
      { type: 'broken-image', selector: '#chosen' },
      { type: 'broken-image', selector: '#footer', rect: { y: 8000 } },
    ])
  }, 30_000)

  it('identifies the failed copy in a nested card and reports only its visible area', async () => {
    const images = frame(`
      ${'<div>'.repeat(8)}
      <div id="gallery" style="width:150px;height:100px;overflow:hidden">
        <img id="copy" src="${COVER}" style="display:none">
        <img id="copy" src="${FAILED}" alt="Portrait" style="display:block;width:300px;height:200px">
      </div>
      ${'</div>'.repeat(8)}
    `)
    const { problems } = await inspectFrame(images)
    expect(problems).toMatchObject([
      {
        type: 'broken-image',
        selector: '#gallery > img:nth-of-type(2)',
        rect: { x: 0, y: 0, width: 150, height: 100 },
      },
    ])
    const { elements } = await inspectFrame(images, { selectors: [problems[0]!.selector] })
    expect(elements).toMatchObject([{ tag: 'img', text: 'Portrait' }])
  }, 30_000)

  it('counts failures beyond the problem limit in document order, independent of the outline', async () => {
    const images = frame(
      Array.from(
        { length: 34 },
        (_, i) => `<img id="photo-${i}" width="40" height="40" src="${FAILED}" style="display:block">`,
      ).join(''),
      { width: 100, height: 1400 },
    )
    const { problemCount, problems, elements } = await inspectFrame(images, { selectors: ['#photo-33'] })
    expect(elements).toMatchObject([{ selector: '#photo-33' }])
    expect(problemCount).toBe(34)
    expect(problems.map((p) => p.selector)).toEqual(Array.from({ length: 30 }, (_, i) => `#photo-${i}`))
  }, 30_000)

  it('reports on the asked-for selectors in place of the outline', async () => {
    const result = await inspectFrame(frame(FAULTY_LAYOUT), { selectors: ['.badge', '.missing', 'p[', 'h2, .pill'] })
    expect(result.elements.map((e) => [e.matched, e.text])).toEqual([
      ['.badge', '12:40'],
      ['h2, .pill', 'A label far too long for its pill'],
      ['h2, .pill', 'Arrivals'],
    ])
    expect(result.unmatched).toEqual([
      { selector: '.missing', reason: 'no visible match' },
      { selector: 'p[', reason: 'invalid selector' },
    ])
  }, 30_000)

  it('reports text its own fixed height cuts off', async () => {
    const clamped = frame(
      '<p class="clamp" style="position:absolute;left:10px;top:10px;width:120px;height:20px;margin:0;line-height:20px;overflow:hidden">Three lines of wrapped text that its twenty pixel box cuts down to one</p>',
    )
    expect((await inspectFrame(clamped)).problems).toEqual([
      expect.objectContaining({ type: 'clipped', detail: 'text cut off by the box (overflow)' }),
    ])
  }, 30_000)

  it('returns every match of every asked-for selector, past the outline’s 64', async () => {
    const rows = ['a', 'b', 'c', 'd']
      .map((group) =>
        Array.from(
          { length: 20 },
          (_, i) => `<span class="${group}" style="display:inline-block;width:4px;height:4px">${i}</span>`,
        ).join(''),
      )
      .join('')
    const result = await inspectFrame(frame(rows), { selectors: ['.a', '.b', '.c', '.d'] })
    expect(result.elements).toHaveLength(80)
    expect(result.unmatched ?? []).toEqual([])
  }, 30_000)

  it('publishes the measured inspection point for both MCP and Orbit', async () => {
    const { agentTouch, agentsInRoom } = await import('../server/realtime/presence.ts')
    const { execTool, newRunState } = await import('../server/resident.ts')
    const actions = await import('../server/actions.ts')
    const { buildMcpServer } = await import('../server/mcp.ts')
    actions.wire(() => {}, agentTouch)
    const canvas = store.createCanvas('inspect', 'owner')
    const owner = actions.resolveActor({ name: 'Owner', kind: 'user' })
    const { html } = frame(
      `${FAULTY_LAYOUT}<img src="${FAILED}" style="position:absolute;top:170px;width:200px;height:100px">`,
    )
    const made = actions.createFrame(canvas.id, { name: 'Screen', html, width: 400, height: 300 }, owner)!
    const client = new Client({ name: 'inspect-test', version: '1.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await buildMcpServer('Owner', 'owner').connect(b)
    await client.connect(a)
    const result = (await client.callTool({
      name: 'inspect_frame',
      arguments: { frame_id: made.id, selectors: ['.badge'], agent_name: 'Scout' },
    })) as { isError?: boolean; content: { text: string }[] }
    await client.close()
    expect(result.isError).toBeFalsy()
    const body = JSON.parse(result.content[0]!.text) as FrameInspection
    expect(body.problemCount).toBe(4)
    expect(body.problems.map((p) => p.type)).toEqual(['off-frame', 'broken-image', 'clipped', 'overlap'])
    expect(body.elements.map((e) => e.text)).toEqual(['12:40'])
    expect(result.content[0]!.text).not.toContain('private-image-token')
    const { x, y, width, height } = body.elements[0]!.rect
    const resident = actions.resolveActor({ name: 'Artist', kind: 'agent' })
    const native = await execTool(
      { type: 'tool_use', id: 'check', name: 'inspect_frame', input: { frame_id: made.id, selectors: ['.badge'] } },
      canvas.id,
      resident,
      newRunState(),
    )
    expect(native.is_error).toBeFalsy()
    const roster = agentsInRoom(canvas.id)
    expect(roster).toHaveLength(2)
    for (const p of roster)
      expect(p).toMatchObject({
        activeFrameId: made.id,
        focus: { kind: 'read', updatedAt: made.updatedAt, point: { x: x + width / 2, y: y + height / 2 } },
      })
    expect(JSON.stringify(roster)).not.toContain('.badge')
    expect(JSON.stringify(roster)).not.toContain('12:40')
  }, 30_000)
})
