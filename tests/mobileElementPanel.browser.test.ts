import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { frameBarrier, nextFrames, pagePerTest, screenshotPath, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const board = {
  ...canvasFrame({ id: 'flyer', name: 'Flyer', x: 0, y: 0, width: 300, height: 440 }),
  html: `<body style="margin:0"><footer style="position:absolute;bottom:15px;left:45px">
    <button style="width:210px;height:60px;background:#ffeedd"><strong id="price" style="font-size:20px">Admission €35</strong></button>
  </footer></body>`,
}
const panel = 'section[aria-label="Element properties"]'
const toggle = panel + ' button[aria-expanded]:not([aria-haspopup])'
const size = panel + ' input[aria-label="Font size"]'
const copy = panel + ' input[aria-label="Edit text"]'
const fill = panel + ' input[aria-label="Fill color"]'

describe.skipIf(!findBrowserPath())('phone element editing', () => {
  const pages = pagePerTest()
  let page: Page
  let writes: string[]
  beforeEach(async () => {
    page = await pages.open()
    writes = []
    page.on('request', (req) => {
      if (req.method() === 'PATCH' && new URL(req.url()).pathname === '/api/frames/flyer')
        writes.push(req.postData() ?? '')
    })
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [board])
    await waitForFrameZoom(page, 1)
    await frameBarrier(page)
    const { x, y, width, height } = await rect('[data-frame-surface]')
    await page.touchscreen.tap(x + width / 2, y + (height * 395) / 440)
    await page.waitForSelector(toggle)
    await page.tap(toggle)
    await page.waitForSelector(size)
  })

  function rect(selector: string) {
    return page.$eval(selector, (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    })
  }
  const value = (selector: string) => page.$eval(selector, (el) => (el as HTMLInputElement).value)
  async function type(selector: string, text: string) {
    await page.tap(selector)
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.sendCharacter(text)
  }

  it('edits the exact label, walks to its button and back, and keeps the pick through undo and a layout change', async () => {
    await expect.poll(() => value(copy)).toBe('Admission €35')
    await type(copy, 'Pass <39> & €')
    await page.keyboard.press('Enter')
    await expect.poll(() => writes[0]).toContain('Pass &lt;39&gt; &amp; €')
    await page.tap('[aria-label="Increase font size"]')
    await expect.poll(() => writes[1]).toContain('21px')
    expect(writes[1]).toContain('Pass &lt;39&gt; &amp; €')
    await page.tap('[aria-label="Choose layer"]')
    await page.waitForSelector('[role="menuitem"]')
    await page.tap('[role="menuitem"]')
    await page.waitForSelector(fill)
    await type(fill, 'ACCD45')
    await page.keyboard.press('Enter')
    await expect.poll(() => writes[2]).toContain('rgb(172, 205, 69)')
    await page.tap('[aria-label="Undo"]:enabled')
    await expect.poll(() => value(fill)).toBe('#ffeedd')
    expect(writes[3]).toContain('21px')
    await page.tap('[aria-label="Redo"]:enabled')
    await expect.poll(() => value(fill)).toBe('#accd45')
    await page.tap('[aria-label="Choose layer"]')
    await page.waitForSelector('[role="menuitem"]:last-child')
    await page.tap('[role="menuitem"]:last-child')
    await page.waitForSelector(copy)
    expect(await value(copy)).toBe('Pass <39> & €')
    expect(await value(size)).toBe('21')
    await page.tap(toggle)
    await page.waitForSelector(size, { hidden: true })
    expect(await page.$('[data-element-outline]')).toBeTruthy()
    await page.setViewport({ width: 1280, height: 800, isMobile: true, hasTouch: true })
    await page.waitForSelector('[data-slot="panel"] input[aria-label="Font size"]')
    expect(await page.$(panel)).toBeNull()
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await page.waitForSelector(toggle)
    await page.tap(toggle)
    await page.waitForSelector(size)
    expect(await value(size)).toBe('21')
  })

  it('changes only the primary family of a multilingual label on a phone', async () => {
    const remote = board.html.replace(
      'Admission €35',
      `<span style="font-family: Original, Georgia, serif">Entry</span>
       <span lang="el" style="font-family: Second, 'DejaVu Sans', sans-serif">Είσοδος</span>`,
    )
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('flyer', { html }), remote)
    const family = panel + ' select[aria-label="Font family"]'
    await expect.poll(() => value(family)).toBe('')
    await page.select(family, 'system-ui, sans-serif')
    const frame = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    const stacks = () => frame.$$eval('#price span', (runs) => runs.map((el) => getComputedStyle(el).fontFamily))
    await expect.poll(stacks).toEqual(['system-ui, Georgia, serif', 'system-ui, "DejaVu Sans", sans-serif'])
    expect(await page.$eval(panel, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect.poll(() => value(family)).toBe('system-ui, Georgia, serif')
    await page.screenshot({ path: screenshotPath('inspector-phone.png') })
    await page.tap('[aria-label="Undo"]:enabled')
    await expect.poll(stacks).toEqual(['Original, Georgia, serif', 'Second, "DejaVu Sans", sans-serif'])
  })

  it('carries a family and italic choice from the narrow phone panel to the desktop', async () => {
    const family = 'select[aria-label="Font family"]'
    const italic = '[aria-label="Italic"]'
    await page.select(panel + ' ' + family, 'ui-monospace, monospace')
    await expect.poll(() => writes.at(-1)).toContain('ui-monospace, monospace')
    await page.tap(panel + ' ' + italic)
    await expect.poll(() => writes.at(-1)).toContain('font-style: italic')
    expect(await page.$eval(panel, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.setViewport({ width: 1280, height: 800, isMobile: true, hasTouch: true })
    await page.waitForSelector('[data-slot="panel"] ' + family)
    expect(await value(family)).toBe('ui-monospace, monospace')
    expect(await page.$eval(italic, (el) => el.getAttribute('aria-pressed'))).toBe('true')
  })

  it('keeps a burst of size taps in order through save and undo', async () => {
    const plus = '[aria-label="Increase font size"]'
    for (let count = 0; count < 4; count++) await page.tap(plus)
    await expect.poll(() => writes.at(-1)).toContain('24px')
    expect(await value(size)).toBe('24')
    await page.tap('[aria-label="Undo"]:enabled')
    await expect.poll(() => value(size)).toBe('23')
    await expect.poll(() => writes.at(-1)).toContain('23px')
  })

  it('keeps focus reachable above the keyboard and discards a pending edit on demotion', async () => {
    await type(size, '28')
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--app-height', '265px')
      document.documentElement.style.setProperty('--keyboard-inset', '303px')
    })
    await nextFrames(page)
    const field = await rect(size)
    const dock = await rect(panel)
    const pick = await rect('[data-element-outline]')
    expect(field.y).toBeGreaterThanOrEqual(dock.y + 56)
    expect(field.y + field.height).toBeLessThanOrEqual(265)
    expect(pick.y + pick.height).toBeLessThan(dock.y)
    expect(await page.$eval(size, (el) => getComputedStyle(el).fontSize)).toBe('16px')
    await page.evaluate(() => window.canvasPageHarness.setRole('comment'))
    await page.waitForSelector(panel, { hidden: true })
    await frameBarrier(page)
    expect(writes).toEqual([])
    await page.evaluate(() => {
      document.documentElement.removeAttribute('style')
      window.canvasPageHarness.setRole('edit')
    })
    await page.waitForSelector(toggle)
    await page.tap(toggle)
    await page.waitForSelector(size)
    expect(await value(size)).toBe('20')
    expect(writes).toEqual([])
  })

  it('never applies an old label over a collaborator’s update', async () => {
    await type(copy, 'Local correction')
    const remote = board.html.replace('Admission €35', 'Their correction')
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('flyer', { html }), remote)
    await page.keyboard.press('Enter')
    await frameBarrier(page)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe(remote)
    expect(await value(copy)).toBe('Local correction')
    await page.tap(panel + ' [aria-label="Cancel"]')
    expect(await value(copy)).toBe('Their correction')
    expect(writes).toEqual([])
  })
})
