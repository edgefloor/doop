import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const product = (name: string, top: number) =>
  `<article data-tondo-name="${name}" style="position:absolute;top:${top}px;left:480px">
     <div data-tondo-name="Actions"><button style="width:140px;height:40px">Add to bag</button></div>
   </article>`
const frame = {
  ...canvasFrame({ id: 'products', name: 'Spring', x: 2200, y: 120, width: 1300, height: 4400 }),
  pageId: 'shop',
  html: product('Linen', 400) + product('Oak', 3600),
}
const pages = [
  { id: 'home', name: 'Home' },
  { id: 'shop', name: 'Storefront' },
]
const field = '[data-slot="find"] input'
const outline = '[data-element-outline]'

describe.skipIf(!findBrowserPath())('Find on a tall board', () => {
  const tabs = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await tabs.open()
    await page.setViewport({ width: 1440, height: 900 })
  })

  async function find() {
    await page.keyboard.down('Control')
    await page.keyboard.press('f')
    await page.keyboard.up('Control')
    await page.waitForSelector(field)
    await page.type(field, 'Add to bag')
  }

  async function expectFocused() {
    await page.waitForFunction(() => {
      const box = document.querySelector('[data-element-outline]')?.getBoundingClientRect()
      if (!box || box.width < 140 || box.top < 100 || box.bottom > innerHeight - 80) return false
      return !!document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('.stage')
    })
  }

  it('switches page without retyping, steps rapidly, reveals the branch and returns to the original view', async () => {
    const home = { ...frame, id: 'homeFrame', name: 'Intro', pageId: 'home', html: '<h1>Home</h1>' }
    await openCanvasPage(page, [home, frame], '', { pages })
    await page.waitForSelector('[data-frame-surface]')
    await page.evaluate(() => window.canvasPageHarness.pan(90))
    const corner = () => page.$eval('[data-frame-surface]', (el) => el.getBoundingClientRect().x)
    const start = await corner()
    await find()
    await page.click('[aria-label="Search page · Home"]')
    await page.waitForSelector('[role="option"]')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-find-row="text"]')
    expect(await page.$eval(field, (el) => (el as HTMLInputElement).value)).toBe('Add to bag')
    await page.waitForFunction(() => document.activeElement?.matches('[data-slot="find"] input'))
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await expectFocused()
    expect(await page.$eval('[data-find-row][aria-current]', (el) => el.textContent)).toContain('Oak')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="treeitem"][aria-selected="true"]')
    expect(
      await page.$eval('[role="treeitem"][aria-selected="true"]', (el) => el.getAttribute('data-row-key')),
    ).toContain('article:nth-of-type(2)')
    // Stepping through Linen didn't leave its whole branch open.
    expect(await page.$$('[role="treeitem"][data-row-key*="button:nth-of-type"]')).toHaveLength(1)
    const left = () => page.$eval(outline, (el) => el.getBoundingClientRect().left)
    const x = await left()
    await page.keyboard.press('ArrowRight')
    await expect.poll(left).toBeCloseTo(x + 1.25, 1)
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    await expect.poll(left).toBeCloseTo(x, 1)
    await page.keyboard.down('Shift')
    await page.keyboard.press('Digit0')
    await page.keyboard.up('Shift')
    await page.waitForSelector('iframe[title="Intro"]')
    await expect.poll(corner).toBeCloseTo(start, 0)
    expect(await page.$(outline)).toBeNull()
  })

  it('centres the layer in a rotated frame, leaves a pan alone and refits the layer on Shift+2', async () => {
    await openCanvasPage(page, [{ ...frame, rotation: 90 }], '?page=shop', { pages, role: 'view' })
    await find()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-element-outline]')?.getBoundingClientRect()
      return r && r.height > 140 && r.x > 300 && r.right < innerWidth - 100
    })
    await page.evaluate(() => window.canvasPageHarness.pan(550))
    const position = () => page.$eval('[data-element-outline]', (el) => el.getBoundingClientRect().x)
    const afterPan = await position()
    await new Promise((resolve) => setTimeout(resolve, 750))
    expect(await position()).toBeCloseTo(afterPan, 0)
    await page.keyboard.down('Shift')
    await page.keyboard.press('Digit2')
    await page.keyboard.up('Shift')
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-element-outline]')?.getBoundingClientRect()
      return r && r.height > 350 && r.x > 300 && r.right < innerWidth - 100
    })
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('products'))).toBe(frame.html)
  })

  it('fits a spread of siblings and keeps every outline on its layer through a nudge', async () => {
    const html = [100, 500, 900]
      .map(
        (x) => `<button style="position:absolute;top:3600px;left:${x}px;width:140px;height:40px">Add to bag</button>`,
      )
      .join('')
    await openCanvasPage(page, [{ ...frame, html }], '?page=shop', { pages })
    await find()
    await page.keyboard.press('Enter')
    await expectFocused()
    await page.keyboard.press('Escape')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('Digit2')
    await page.keyboard.up('Shift')
    const boxes = () =>
      page.$$eval('[data-element-outline], [data-picked-element]', (els) =>
        els
          .map((el) => {
            const { x, right, width } = el.getBoundingClientRect()
            return { x, right, width }
          })
          .sort((a, b) => a.x - b.x),
      )
    await expect
      .poll(async () => (await boxes()).map(({ x, right }) => x > 300 && right < 900))
      .toEqual([true, true, true])
    const before = await boxes()
    await page.keyboard.down('Shift')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.up('Shift')
    await expect
      .poll(async () => (await boxes()).map(({ x }, i) => Math.round(((x - before[i]!.x) * 140) / before[i]!.width)))
      .toEqual([10, 10, 10])
  })

  it('taps a result directly through the phone sheet and reopens Layers at the chosen branch', async () => {
    await page.setViewport({ width: 375, height: 760, hasTouch: true, isMobile: true })
    await openCanvasPage(page, [frame], '?page=shop', { pages })
    await page.waitForSelector('[data-frame-preview="products"]')
    await page.tap('[aria-label="Layers"]')
    await page.waitForSelector('[aria-label="Find"]', { visible: true })
    await page.locator('[aria-label="Find"]').click()
    await page.waitForSelector(field)
    await page.type(field, 'Add to bag')
    await page.waitForSelector('[data-find-row="text"]')
    const rows = await page.$$('[data-find-row="text"]')
    await rows[1]!.tap()
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await expectFocused()
    expect(await page.$eval(outline, (el) => el.getBoundingClientRect().left)).toBeCloseTo(100, 0)
    await page.tap('[aria-label="Layers"]')
    await page.waitForSelector('[role="treeitem"][aria-selected="true"]')
  })
})
