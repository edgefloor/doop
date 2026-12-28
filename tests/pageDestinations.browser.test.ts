import { describe, expect, it } from 'vitest'
import { TONDO_ATTR } from '../shared/tondoAttrs'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, screenshotPath } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const pages = Array.from({ length: 60 }, (_, i) => ({
  id: 'p' + i,
  name:
    i === 47 || i === 51
      ? 'Shop / Checkout / Review'
      : ['Web', 'Mobile', 'Kiosk'][Math.floor(i / 20)] +
        ' / ' +
        ['Browse', 'Product', 'Basket', 'Delivery', 'Payment'][Math.floor(i / 4) % 5] +
        ' / ' +
        ['Default', 'Loading', 'Error', 'Complete'][i % 4],
}))

const products = ['Linen', 'Oak', 'Stone']
  .map(
    (material) => `
  <article style="border-top:1px solid #ccc;padding-bottom:12px">
    <h3>${material}</h3>
    <div ${TONDO_ATTR.name}="Actions">
      <button style="background:#28392e;border:0;border-radius:20px;padding:8px 20px;color:white">Add to bag</button>
    </div>
  </article>`,
  )
  .join('')

const frames = pages.flatMap(({ id }) =>
  [
    'Cart summary',
    id === 'p51' ? 'Express delivery' : id === 'p47' ? 'Standard delivery' : 'Payment options',
    'Receipt',
  ].map((name, i) => ({
    ...canvasFrame({ id: id + '-' + i, name, x: i * 390, y: 0, width: 350, height: 480 }),
    pageId: id,
    html: `<body style="font:16px sans-serif;background:#f8f6f1;margin:24px">
      <small>ATELIER &nbsp; / &nbsp; CHECKOUT</small><h2>${name}</h2>${products}</body>`,
  })),
)

describe.skipIf(!findBrowserPath())('page destinations', () => {
  const tabs = pagePerTest()
  const switcher = '[aria-label="Switch page"][data-slot="menu-button"]'
  const picker = '[data-slot="popover-content"] [role="combobox"]'
  const move = 'button[aria-label="Move selection to page"]'
  const option = (id: string) => `[role="option"][data-value="${id}"]`
  it('respects a standalone shape lock in both move controls', async () => {
    const page = await tabs.open()
    await page.setViewport({ width: 1100, height: 720 })
    const shape = {
      ...frames[0]!,
      html: '<body data-tondo-canvas-element="true"><div data-tondo-locked="" data-tondo-drawing="rect"></div></body>',
    }
    await openCanvasPage(page, [shape, frames[1]!], '', { pages: pages.slice(0, 2) })
    const row = '[data-row-key^="p0-0"]'
    await page.waitForSelector(row)
    await page.click(row)
    await page.waitForSelector(move + ':disabled')
    await page.click(row, { button: 'right' })
    const trigger = await page.waitForSelector('::-p-aria(Move to page)')
    expect(await trigger!.evaluate((el) => el.getAttribute('aria-disabled'))).toBe('true')
  })

  it('keeps a layer query while resolving identical page names and reveals both destinations on return', async () => {
    const page = await tabs.open()
    await page.setViewport({ width: 1440, height: 900 })
    await openCanvasPage(page, frames, '?page=p47', { name: 'Atelier · Storefront', pages })
    await page.click('[data-slot="pages-panel"] [aria-label="Find"]')
    const find = '[data-slot="find"] input'
    await page.type(find, 'Add to bag')
    await page.click('[aria-label="Search page · Shop / Checkout / Review"]')
    await page.waitForSelector(picker)
    await page.keyboard.type('checkout')
    expect(await page.$$('[role="option"]')).toHaveLength(2)
    expect(await page.$eval(option('p47'), (el) => el.textContent)).toContain('Standard delivery')
    expect(await page.$eval(option('p51'), (el) => el.textContent)).toContain('Express delivery')
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: screenshotPath('find-pages.png') })
    await page.keyboard.type(' express')
    expect(await page.$$('[role="option"]')).toHaveLength(1)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.matches('[data-slot="find"] input'))
    expect(await page.$eval(find, (el) => (el as HTMLInputElement).value)).toBe('Add to bag')
    const hits = await page.$$('[data-find-row="text"]')
    expect(hits).toHaveLength(9)
    await hits[4]!.click()
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="treeitem"][aria-selected="true"]')
    const selected = await page.$eval('[role="treeitem"][aria-selected="true"]', (el) =>
      el.getAttribute('data-row-key'),
    )
    expect(selected).toContain('p51-1|')
    expect(selected).toContain('article:nth-of-type(2)')
    expect(
      await page.$eval('[data-page-id="p51"] [aria-current]', (el) => {
        const row = el.parentElement!.getBoundingClientRect()
        const list = el.parentElement!.parentElement!.getBoundingClientRect()
        return row.top >= list.top && row.bottom <= list.bottom
      }),
    ).toBe(true)
    const groups = await page.$$eval('[role="treeitem"] [title]', (els) => els.map((el) => el.getAttribute('title')))
    expect(groups).toEqual(expect.arrayContaining(['Linen', 'Oak', 'Stone']))
    expect(await page.$eval('[data-page-id="p51"] [aria-current]', (el) => el.textContent)).toContain('52')
    await page.screenshot({ path: screenshotPath('layer-arrival.png') })
    await page.click(move)
    await page.waitForSelector(picker)
    await page.keyboard.type('checkout')
    expect(await page.$(option('p51'))).toBeNull()
    await page.screenshot({ path: screenshotPath('move-pages.png') })
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    await page.waitForFunction((selector) => document.activeElement?.matches(selector), {}, move)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Delete')
    expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['p51-1'])
    expect(await page.$eval('[role="treeitem"][aria-selected="true"]', (el) => el.getAttribute('data-row-key'))).toBe(
      selected,
    )
    await page.click(switcher)
    await page.waitForSelector(picker)
    await page.keyboard.type('checkout')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-page-id="p47"] [aria-current]')
  })

  it('keeps the last destination reachable from the Layers context menu', async () => {
    const page = await tabs.open()
    await page.setViewport({ width: 1100, height: 720 })
    await openCanvasPage(page, frames, '', { pages })
    await page.click('[data-row-key="p0-1"]', { button: 'right' })
    await page.locator('::-p-aria(Move to page)').click()
    const menu = '[data-slot="context-menu-sub-content"]'
    await page.waitForSelector(menu)
    expect(await page.$$(menu + ' [role="menuitem"]')).toHaveLength(59)
    const last = await page.$(menu + ' [role="menuitem"]:last-child')
    await last!.scrollIntoView()
    expect(await last!.isIntersectingViewport()).toBe(true)
    expect(await last!.evaluate((el) => el.textContent)).toContain(pages.at(-1)!.name)
  })

  it('updates while open, handles no results, and navigates a read-only phone sheet', async () => {
    const page = await tabs.open()
    await page.setViewport({ width: 375, height: 760, hasTouch: true, isMobile: true })
    await openCanvasPage(page, frames, '', { name: 'Atelier · Storefront', pages, role: 'view' })
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    await page.tap('[aria-label="Layers"]')
    await page.waitForSelector(switcher, { visible: true })
    await page.locator(switcher).click()
    await page.waitForSelector(picker)
    expect(await page.$eval(picker, (input) => getComputedStyle(input).fontSize)).toBe('16px')
    await page.keyboard.type('checkout express')
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: screenshotPath('phone-pages.png') })
    expect(await page.$$('[role="option"]')).toHaveLength(1)
    await page.evaluate(() => window.canvasPageHarness.patchFrame('p51-1', { name: 'Overnight' }))
    await page.waitForSelector('[data-slot="command-empty"]')
    await page.keyboard.press('Enter')
    expect(await page.$('[data-page-id="p0"] [aria-current]')).not.toBeNull()
    await page.click(picker, { count: 3 })
    await page.keyboard.type('overnight')
    await page.waitForSelector(option('p51'))
    await page.tap(option('p51'))
    await page.waitForSelector('[data-page-id="p51"] [aria-current]')
    await page.tap('[data-row-key="p51-1"]')
    expect(await page.$(move)).toBeNull()
    expect(await page.$('[aria-label="Add page"]')).toBeNull()
  })
})
