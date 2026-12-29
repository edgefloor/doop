import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* The stage, inspector and player all listen for Escape. Run them together
   so closing one cannot silently drop the selection underneath. */
describe.skipIf(!findBrowserPath())('prototype authoring on the canvas', () => {
  const pages = pagePerTest()
  it('previews without changing the link and returns from play to the same control in a narrower window', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1550, height: 900 })
    const start = canvasFrame({ id: 'start', name: 'Start', x: 0, y: 0, width: 320, height: 480 })
    start.html = `<!doctype html><body style="margin:0">
      <button style="width:100%;height:100vh" data-tondo-on="click" data-tondo-action="navigate:one">Select</button>
    </body>`
    const one = canvasFrame({ id: 'one', name: 'Seat', x: 420, y: 0, width: 320, height: 480 })
    const two = { ...one, x: 840, id: 'two' }
    await openCanvasPage(page, [start, one, two])
    await waitForFrameZoom(page, 3)
    const source = await page.waitForSelector('iframe[title="Start"]')
    await (await source!.contentFrame())!.waitForSelector('button')
    // The stage catches the pick above the sandboxed document.
    const box = (await source!.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('[role="tab"]::-p-text(Prototype)').click()
    const target = '[aria-label="Target frame 1"]'
    await page.locator(target).click()
    await page.waitForSelector('[role="combobox"]:focus')
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector('[data-proto-highlight="two"]')
    await page.waitForSelector('[data-proto-preview="two"]')
    expect(await page.$('[data-element-size]')).toBeNull()
    await page.keyboard.press('Escape')
    await page.waitForSelector(target + ':focus')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('start'))).toBe(start.html)

    await page.evaluate(() => {
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'tondo:proto-result' && event.data.on) document.body.dataset.playing = 'true'
      })
    })
    await page.focus('[data-test-prototype]')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-prototype-player]:focus')
    const captured = await page.evaluate(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData(
        'text/plain',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100"/></svg>',
      )
      return ['copy', 'cut', 'paste'].map((type) => {
        const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData })
        document.body.dispatchEvent(event)
        return event.defaultPrevented
      })
    })
    expect(captured).toEqual([false, false, false])
    const screen = await page.waitForSelector('[data-proto-screen="start"] iframe')
    const doc = await screen!.contentFrame()
    await doc!.waitForSelector('button')
    await page.waitForSelector('body[data-playing]')
    await doc!.click('button')
    await page.waitForSelector('[data-proto-screen="one"]')
    await page.setViewport({ width: 870, height: 640 })
    await page.waitForSelector('[data-proto-role="still"][data-proto-screen="one"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-test-prototype]:focus')
    expect(await page.$eval(target, (el) => el.textContent)).toContain('Seat')
    expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['start'])
  })
})
