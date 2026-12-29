import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { frameBarrier, nextFrames, pagePerTest, screenshotPath, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* The whole page owns arrow nudges too. While a path is open only its
   selected control should move, even when edit access goes away mid-step. */
describe.skipIf(!findBrowserPath())('path controls on the canvas page', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  async function openTriangle() {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 860 })
    const frame = canvasFrame({ id: 'mark', name: 'Triangle', x: 0, y: 0, width: 400, height: 300 })
    frame.html = `<body style="margin:0">
      <svg data-tondo-drawing="path" width="400" height="300"><path d="M 200 20 L 380 280 L 20 280 Z"/></svg>
    </body>`
    const writes: { method: string; body: string }[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/frames/mark' && ['DELETE', 'PATCH'].includes(req.method()))
        writes.push({ method: req.method(), body: req.postData() ?? '' })
    })
    await openCanvasPage(page, [frame])
    await waitForFrameZoom(page, 1)
    await frameBarrier(page)
    const center = await page.$eval('[data-frame-surface]', (el) => {
      const box = el.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
    await page.mouse.click(center.x, center.y, { count: 2, delay: 60 })
    const last = '[data-path-edit-anchor="2"]'
    await page.waitForSelector(last, { timeout: 5000 })
    await frameBarrier(page)
    await page.click(last)
    return { page, frame, last, writes }
  }

  it('keeps a pending nudge through a peer rename and saves against the renamed revision', async () => {
    const { page, last, writes } = await openTriangle()
    const x = () => page.$eval(last, (el) => el.getBoundingClientRect().x)
    const before = await x()
    await page.keyboard.press('ArrowRight')
    const moved = await x()
    expect(moved).toBeGreaterThan(before)
    await page.evaluate(() => window.canvasPageHarness.patchFrame('mark', { name: 'Renamed', updatedAt: 7 }))
    await frameBarrier(page)
    expect(await x()).toBeCloseTo(moved, 2)
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]!.method).toBe('PATCH')
    const patch = JSON.parse(writes[0]!.body)
    expect(patch.expectedUpdatedAt).toBe(7)
    expect(patch.html).toContain('L 21 280')
    expect(patch).not.toHaveProperty('name')
  })

  it.each(['resize', 'path edit'])('drops a pending nudge on a peer %s', async (change) => {
    const { page, frame, last, writes } = await openTriangle()
    const x = () => page.$eval(last, (el) => el.getBoundingClientRect().x)
    const before = await x()
    await page.keyboard.press('ArrowRight')
    expect(await x()).toBeGreaterThan(before)
    const patch = change === 'resize' ? { width: 440 } : { html: frame.html.replace('200 20', '200 40') }
    await page.evaluate((patch) => window.canvasPageHarness.patchFrame('mark', patch), patch)
    await expect.poll(x).toBeCloseTo(before, 2)
    // Exiting flushes any still-pending nudge.
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-path-editor]', { hidden: true })
    await nextFrames(page)
    expect(writes).toEqual([])
  })

  it('protects the selection after tabbing past the path toolbar and leaves text editing native', async () => {
    const { page, frame, writes } = await openTriangle()
    const keys = page.keyboard
    await keys.press('Tab')
    expect(await page.$('[data-path-editor] button:focus')).toBeTruthy()
    const outsideButton = 'button:focus:not([data-path-editor] button)'
    for (let i = 0; i < 6 && !(await page.$(outsideButton)); i++) await keys.press('Tab')
    expect(await page.$(outsideButton)).toBeTruthy()
    const selection = () => page.evaluate(() => window.canvasPageHarness.selectedIds())
    expect(await selection()).toEqual(['mark'])
    await keys.press('Delete')
    await keys.down('Shift')
    await keys.press('Backspace')
    await keys.up('Shift')
    await page.focus('[role="tree"]')
    expect(await page.$('[role="tree"]:focus')).toBeTruthy()
    await keys.press('Delete')
    await nextFrames(page)
    expect(await selection()).toEqual(['mark'])
    expect(writes).toEqual([])
    expect(await page.$$('[data-path-edit-anchor]')).toHaveLength(3)
    await keys.down('Control')
    await keys.press('k')
    await keys.up('Control')
    const field = '[data-slot="modal"] input[role="combobox"]:focus'
    await page.waitForSelector(field, { timeout: 5000 })
    await keys.type('abc')
    await keys.press('Backspace')
    await keys.press('ArrowLeft')
    await keys.press('Delete')
    expect(await page.$eval(field, (el) => (el as HTMLInputElement).value)).toBe('a')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('mark'))).toBe(frame.html)
  })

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
