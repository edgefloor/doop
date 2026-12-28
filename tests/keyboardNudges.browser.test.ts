import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame } from '../shared/types'
import { findBrowserPath } from '../server/screenshot'
import { nextFrames, pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const board = canvasFrame({ id: 'f', name: 'Deliveries', x: 10, y: 30, width: 440, height: 240 })
board.html = `<!doctype html><html><head><style>
  body { margin: 0 }
  article { position: relative; margin: 20px; height: 200px; background: beige }
  h1, span { position: absolute; left: 20px; top: 30px; margin: 0 }
  span { left: 300px; padding: 8px; background: palegreen }
</style></head><body><main><article><h1 id="title">April deliveries</h1><span id="badge">On track</span></article></main></body></html>`

describe.skipIf(!findBrowserPath())('keyboard adjustments on the canvas', () => {
  const pages = pagePerTest()
  let page: Page
  let writes: Partial<Frame>[]

  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1600, height: 900 })
    writes = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/f')
        writes.push(JSON.parse(request.postData()!))
    })
  })

  async function select(role: 'edit' | 'view' | 'comment' = 'edit') {
    await openCanvasPage(page, [board], '', { role })
    await waitForFrameZoom(page, 1)
    const frame = (await (await page.waitForSelector('iframe[title="Deliveries"]'))!.contentFrame())!
    await frame.waitForSelector('#badge')
    await page.click('[data-frame-title]')
    return frame
  }

  async function chord(key: 'z' | 'y' | 'ArrowDown') {
    const modifier = key === 'ArrowDown' ? 'Shift' : 'Control'
    await page.keyboard.down(modifier)
    await page.keyboard.press(key)
    await page.keyboard.up(modifier)
  }

  it('moves a frame by design pixels and immediately undoes the entire run, including repeats', async () => {
    await select()
    const position = () => page.$eval('[data-frame-title]', (el) => el.getBoundingClientRect().x)
    const start = await position()
    for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowLeft')
    await page.keyboard.up('ArrowLeft')
    await chord('ArrowDown')
    await nextFrames(page)
    expect(await position()).toBeLessThan(start)
    await chord('z')
    await expect
      .poll(() => writes)
      .toMatchObject([
        { x: 6, y: 40 },
        { x: 10, y: 30 },
      ])
    await expect.poll(position).toBeCloseTo(start)
    await chord('y')
    await expect.poll(() => writes[2]).toMatchObject({ x: 6, y: 40 })
    await expect.poll(position).toBeLessThan(start)
  })

  it('separates adjacent siblings, keeps the pick through undo and redo, and leaves fields alone', async () => {
    const frame = await select()
    const positions = () =>
      frame.$$eval('article > *', (els) =>
        els.map((el) => {
          const { x, y } = el.getBoundingClientRect()
          return [x, y]
        }),
      )
    const original = await frame.evaluateHandle(() => document)
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    await chord('ArrowDown')
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(positions).toEqual([
      [41, 60],
      [318, 50],
    ])
    await chord('z')
    await expect.poll(positions).toEqual([
      [41, 60],
      [320, 50],
    ])
    await chord('y')
    await expect.poll(positions).toEqual([
      [41, 60],
      [318, 50],
    ])
    await page.waitForSelector('[data-row-key="f|#badge"][aria-selected="true"]')
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('[aria-label="X position"]')?.value === '298',
    )
    expect(await frame.evaluate((first) => document === first, original)).toBe(true)
    await page.focus('[aria-label="X position"]')
    await page.keyboard.press('ArrowLeft')
    await nextFrames(page)
    expect(await positions()).toEqual([
      [41, 60],
      [318, 50],
    ])
    expect(writes).toHaveLength(4)
  })

  it('orders a delete immediately after a move so undo restores the moved layer first', async () => {
    const frame = await select()
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Delete')
    await expect.poll(() => writes.length).toBe(2)
    expect(writes[0]?.html).toContain('left: 21px')
    expect(writes[1]?.html).not.toContain('April deliveries')
    await frame.waitForSelector('#title', { hidden: true })
    await chord('z')
    await frame.waitForSelector('#title')
    const left = () => frame.$eval('#title', (el) => el.getBoundingClientRect().x)
    await expect.poll(left).toBe(41)
    await chord('z')
    await expect.poll(left).toBe(40)
  })

  it('lets a phone inspector sheet keep its arrows after a touch selection', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [board])
    await waitForFrameZoom(page, 1)
    await page.tap('[data-frame-title]')
    await page.waitForSelector('[role="dialog"] [aria-label="Width"]')
    await page.keyboard.press('ArrowRight')
    await chord('ArrowDown')
    await nextFrames(page)
    expect(await page.$eval('div[data-frame-box]', (el) => [el.style.left, el.style.top])).toEqual(['10px', '30px'])
    expect(writes).toEqual([])
  })

  it('keeps a failed adjustment visible and undoable, and can save the next adjustment', async () => {
    const frame = await select()
    await page.evaluate(() => {
      const send = window.fetch
      window.fetch = async (input, init) => {
        if (init?.method === 'PATCH' && String(input) === '/api/frames/f') {
          window.fetch = send
          return Response.json({ error: 'Movement refused' }, { status: 409 })
        }
        return send(input, init)
      }
    })
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    const left = () => frame.$eval('#title', (el) => el.getBoundingClientRect().x)
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => document.body.innerText.includes('Movement refused'))
    expect(await left()).toBe(41)
    await chord('z')
    await expect.poll(left).toBe(40)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(left).toBe(39)
    await expect.poll(() => writes.length).toBe(2)
    expect(writes[1]?.html).toContain('left: 19px')
  })

  it.each(['view', 'comment'] as const)('leaves frames and layers alone on a %s link', async (role) => {
    const frame = await select(role)
    await chord('ArrowDown')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Escape')
    await nextFrames(page)
    expect(await frame.$eval('#title', (el) => el.getBoundingClientRect().x)).toBe(40)
    expect(writes).toEqual([])
  })
})
