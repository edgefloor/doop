import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { nextFrames, pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const board = canvasFrame({ id: 'board', name: 'Board', x: 0, y: 0, width: 310, height: 360 })
// A free-positioned layer can move by a small amount. In a flow layout
// the same drag can land back in the original slot without changing anything.
board.html = `<body style="margin:0">
  <div id="top" style="position:absolute;left:0;top:0;width:310px;height:180px;background:pink">Top</div>
  <div style="position:absolute;top:180px;width:310px;height:180px;background:skyblue">Bottom</div>
</body>`

describe.skipIf(!findBrowserPath())('touch navigation over artwork', () => {
  const pages = pagePerTest()
  let page: Page
  let writes: string[]
  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true })
    writes = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/board')
        writes.push(request.url())
    })
  })

  const rect = () =>
    page.$eval('[data-frame-surface]', (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    })

  async function open(role: 'edit' | 'view' | 'comment' = 'edit', locked = false) {
    await openCanvasPage(page, [{ ...board, locked }], '', { role })
    await waitForFrameZoom(page, 1)
    const frame = (await (await page.waitForSelector('iframe[title="Board"]'))!.contentFrame())!
    await frame.waitForSelector('#top')
    const before = await rect()
    return { before, x: Math.round(before.x + before.width / 2), y: Math.round(before.y + before.height / 4) }
  }

  async function unchanged() {
    await nextFrames(page)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('board'))).toBe(board.html)
    expect(
      await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('[data-frame-box]')!
        return [box.style.left, box.style.top]
      }),
    ).toEqual(['0px', '0px'])
    expect(writes).toEqual([])
  }

  it('pans from a layer, then picks it precisely and pans outside the selection without losing it', async () => {
    const { x, y, before } = await open()
    const finger = await page.touchscreen.touchStart(x, y)
    await finger.move(x + 24, y + 34)
    await finger.end()
    expect((await rect()).x).toBeCloseTo(before.x + 24, 0)
    expect((await rect()).y).toBeCloseTo(before.y + 34, 0)
    expect(await page.$('[data-frame-selection], [data-element-outline]')).toBeNull()
    await page.touchscreen.tap(x + 24, y + 34)
    await page.waitForSelector('[data-element-outline]')
    const height = await page.$eval('[data-element-outline]', (el) => el.getBoundingClientRect().height)
    expect(height).toBeCloseTo(before.height / 2, 0)
    const below = Math.round(y + 34 + before.height / 2)
    const second = await page.touchscreen.touchStart(x, below)
    await second.move(x - 30, below)
    await second.end()
    expect((await rect()).x).toBeCloseTo(before.x - 6, 0)
    expect(await page.$('[data-element-outline]')).toBeTruthy()
    await unchanged()
  })

  it.each(['view', 'comment'] as const)('pans over a selected frame with %s access', async (role) => {
    const { x, y, before } = await open(role)
    await page.touchscreen.tap(x, y)
    await page.waitForSelector('[data-frame-selection]')
    const finger = await page.touchscreen.touchStart(x, y)
    await finger.move(x + 40, y)
    await finger.end()
    expect((await rect()).x).toBeCloseTo(before.x + 40, 0)
    expect(await page.$('[data-element-outline]')).toBeNull()
    await unchanged()
  })

  it.each([true, false])(
    'keeps the midpoint anchored, then pans with the surviving touch (first lifts: %s)',
    async (firstLifts) => {
      const { x, y, before } = await open()
      const left = await page.touchscreen.touchStart(x - 50, y)
      const right = await page.touchscreen.touchStart(x + 50, y)
      await left.move(x - 70, y + 10)
      await right.move(x + 80, y + 10)
      const zoomed = await rect()
      expect(zoomed.width / before.width).toBeCloseTo(1.5, 2)
      expect(zoomed.x + (x - before.x) * 1.5).toBeCloseTo(x + 5, 0)
      expect(zoomed.y + (y - before.y) * 1.5).toBeCloseTo(y + 10, 0)
      const survivor = firstLifts ? right : left
      await (firstLifts ? left : right).end()
      await survivor.move(x + (firstLifts ? 80 : -70) + 32, y + 30)
      await survivor.end()
      const after = await rect()
      expect(after.x).toBeCloseTo(zoomed.x + 32, 0)
      expect(after.y).toBeCloseTo(zoomed.y + 20, 0)
      expect(await page.$('[data-frame-selection], [data-element-outline]')).toBeNull()
      await unchanged()
    },
  )

  it('cancels a pending tap on blur or when the target is locked before release', async () => {
    const { x, y, before } = await open()
    const first = await page.touchscreen.touchStart(x, y)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await first.move(x + 32, y)
    await first.end()
    expect(await rect()).toEqual(before)
    const second = await page.touchscreen.touchStart(x, y)
    await page.evaluate(() => window.canvasPageHarness.patchFrame('board', { locked: true }))
    await second.end()
    expect(await page.$('[data-frame-selection], [data-element-outline]')).toBeNull()
    await unchanged()
  })

  it('lets a pinch take over on a picked layer without moving it or picking the other layer', async () => {
    const { x, y, before } = await open()
    await page.touchscreen.tap(x, y)
    await page.waitForSelector('[data-element-outline]')
    const first = await page.touchscreen.touchStart(x, y)
    const second = await page.touchscreen.touchStart(x, Math.round(y + before.height / 2))
    await second.move(x, Math.round(y + before.height / 2 + 40))
    await second.end()
    const zoomed = await rect()
    await first.move(x + 40, y)
    await first.end()
    expect((await rect()).x).toBeCloseTo(zoomed.x + 40, 0)
    expect(await page.$eval('[data-element-outline]', (el) => el.getBoundingClientRect().y)).toBeCloseTo(zoomed.y, 0)
    await unchanged()
  })

  it('keeps a deliberate drag available after tapping to select', async () => {
    const { x, y, before } = await open()
    await page.touchscreen.tap(x, y)
    await page.waitForSelector('[data-element-outline]')
    const finger = await page.touchscreen.touchStart(x, y)
    await finger.move(x + 26, y + 34)
    await finger.end()
    await expect.poll(() => page.evaluate(() => window.canvasPageHarness.frameHtml('board'))).not.toBe(board.html)
    await expect
      .poll(() => page.$eval('[data-element-outline]', (el) => el.getBoundingClientRect().y))
      .toBeGreaterThan(before.y + 10)
    expect(await rect()).toEqual(before)
  })

  it('treats a locked surface as paper', async () => {
    const { x, y, before } = await open('edit', true)
    const finger = await page.touchscreen.touchStart(x, y)
    await finger.move(x, y - 25)
    await finger.end()
    await page.touchscreen.tap(x, y)
    expect((await rect()).y).toBeCloseTo(before.y - 25, 0)
    expect(await page.$('[data-frame-selection], [data-element-outline]')).toBeNull()
    await unchanged()
  })
})
