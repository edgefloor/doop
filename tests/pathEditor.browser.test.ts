import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { frameBarrier, nextFrames, pagePerTest, screenshotPath, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* The whole page owns arrow nudges too. While a path is open only its
   selected control should move, even when edit access goes away mid-step. */
describe.skipIf(!findBrowserPath())('path controls on the canvas page', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  it.each([1440, 390])('keeps an arrow adjustment inside the path at width %i', async (width) => {
    const page = await pages.open()
    const frame = {
      ...canvasFrame({ id: 'mark', name: 'Swift', x: 0, y: 0, width: 640, height: 480 }),
      html: `<body style="margin:0;background:#f8f6f1">
        <svg data-tondo-drawing="path" data-name="Wing" width="640" height="480">
          <path fill="#233e37" d="M72 92 C72 92 240 158 316 200 C392 148 568 -4 568 72
            C568 72 480 242 424 276 C368 310 466 404 466 404 L306 314 L162 392
            C162 392 268 314 204 272 C140 230 72 92 72 92 Z"/>
        </svg></body>`,
    }
    const writes: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'PATCH' && new URL(req.url()).pathname === '/api/frames/mark')
        writes.push(req.postData() ?? '')
    })
    await page.setViewport({ width, height: 860 })
    await openCanvasPage(page, [frame], '', { name: 'Flight studies' })
    await waitForFrameZoom(page, 1)
    await frameBarrier(page)
    const board = () =>
      page.$eval('[data-frame-surface]', (el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return { x, y, width, height }
      })
    const before = await board()
    await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2, { count: 2, delay: 60 })
    const tip = '[data-path-handle="1-handleOut"]'
    await page.waitForSelector(tip, { timeout: 5000 })
    await frameBarrier(page)
    await page.click(tip)
    await page.screenshot({ path: screenshotPath(`tondo-full-${width}.png`) })
    const usable = await page.$$eval('div[data-path-editor] button', (buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      }),
    )
    expect(usable).toEqual([true, true, true])
    const x = () => page.$eval(tip, (el) => el.getBoundingClientRect().x)
    const old = await x()
    await page.keyboard.down('Shift')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.up('Shift')
    expect(await x()).toBeCloseTo(old + (10 * before.width) / frame.width, 1)
    expect(await board()).toEqual(before)
    await page.evaluate(() => window.canvasPageHarness.setRole('view'))
    await page.waitForSelector('[data-path-editor]', { hidden: true, timeout: 5000 })
    await nextFrames(page)
    expect(writes).toEqual([])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('mark'))).toBe(frame.html)
  })
})
