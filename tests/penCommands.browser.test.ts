import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('commands on a changing selection', () => {
  const pages = pagePerTest()

  let page: Page
  const modal = '[data-slot="modal"][data-state="open"]'
  const active = modal + ' [role="option"][aria-selected="true"]'

  beforeEach(async () => {
    page = await pages.open()
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'platform', { value: 'Linux' }))
    await page.setViewport({ width: 1440, height: 860 })
  })

  async function ctrl(key: 'a' | 'k' | 'z') {
    await page.keyboard.down('Control')
    await page.keyboard.press(key)
    await page.keyboard.up('Control')
  }

  async function palette(name: string) {
    await ctrl('k')
    await page.waitForSelector(modal + ' input[role="combobox"]:focus')
    await page.keyboard.type(name)
    expect(await page.$eval(active, (el) => el.textContent)).toContain(name)
  }

  async function command(name: string) {
    await palette(name)
    await page.keyboard.press('Enter')
    await page.waitForSelector(modal, { hidden: true })
  }

  it('rechecks the individual layers when a peer locks one while choosing Distribute', async () => {
    const frame = canvasFrame({ id: 'card', name: 'Cover', x: 50, y: 80, width: 500, height: 310 })
    frame.html = '<body><div id="a">One</div><div id="b">Two</div><div id="c">Three</div></body>'
    await openCanvasPage(page, [frame])
    await ctrl('a')
    await page.keyboard.press('Enter')
    await ctrl('a')
    await palette('Distribute horizontal spacing')
    const disabled = () => page.$eval(active, (el) => el.getAttribute('aria-disabled'))
    expect(await disabled()).toBe('false')
    await page.evaluate(
      (html) => window.canvasPageHarness.patchFrame('card', { html }),
      frame.html.replace('id="b"', 'id="b" data-tondo-locked'),
    )
    await expect.poll(disabled).toBe('true')
    expect(await page.$eval(active, (el) => el.textContent)).toContain('three unlocked objects')
    await page.keyboard.press('Enter')
    await page.waitForSelector(modal + ' input:focus')
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('card', { html }), frame.html)
    await expect.poll(disabled).toBe('false')
  })

  it('does not finish the draft when Enter repeats after palette Undo', async () => {
    await openCanvasPage(page, [canvasFrame({ id: 'card', name: 'Cover', x: 50, y: 80, width: 500, height: 310 })])
    const writes: string[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/frames/card' && req.method() === 'PATCH') writes.push(req.method())
    })
    const points = () => page.$$eval('[data-path-anchor]', (items) => items.length)
    await page.keyboard.press('p')
    await page.mouse.click(645, 430)
    await page.mouse.click(700, 390)
    await page.mouse.click(760, 420)
    await page.mouse.click(810, 470)
    await expect.poll(points).toBe(4)
    await palette('Undo')
    await page.keyboard.down('Enter')
    await page.waitForSelector(modal, { hidden: true })
    await expect.poll(points).toBe(3)
    // A second keydown without a keyup is an actual browser repeat.
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    expect(await points()).toBe(3)
    expect(writes).toEqual([])
    await page.keyboard.press('Enter')
    await expect.poll(points).toBe(0)
    await expect.poll(() => writes).toEqual(['PATCH'])
  })

  it('protects the previous edit through constrained placement, palette history, zoom and cancellation', async () => {
    const requests: string[] = []
    page.on('request', (req) => {
      if (/\/api\/frames\//.test(req.url()) && ['DELETE', 'PATCH'].includes(req.method())) requests.push(req.method())
    })
    await openCanvasPage(page, [canvasFrame({ id: 'card', name: 'Cover', x: 50, y: 80, width: 500, height: 310 })])
    const keys = page.keyboard
    const points = () => page.$$eval('[data-path-anchor]', (items) => items.length)
    const selection = () => page.evaluate(() => window.canvasPageHarness.selectedIds())
    await ctrl('a')
    expect(await selection()).toEqual(['card'])
    await keys.press('ArrowRight')
    await expect.poll(() => requests).toEqual(['PATCH'])
    await keys.press('p')
    await page.mouse.click(545, 430)
    await page.mouse.move(640, 310)
    await page.mouse.down()
    await page.mouse.move(701, 306, { steps: 4 })
    await page.mouse.up()
    await keys.down('Shift')
    await page.mouse.click(785, 429)
    await expect.poll(points).toBe(3)
    await keys.press('Delete')
    await keys.up('Shift')
    expect(await selection()).toEqual(['card'])
    expect(requests).toEqual(['PATCH'])
    expect(await points()).toBe(2)
    await palette('Delete')
    expect(await page.$eval(active, (el) => el.textContent)).toContain('Finish or cancel the path first')
    await keys.press('Enter')
    await page.waitForSelector(modal + ' input:focus')
    await keys.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    await command('Undo')
    await expect.poll(points).toBe(1)
    await command('Redo')
    await expect.poll(points).toBe(2)
    const zoom = () => page.$eval('.stage', (el) => Number(getComputedStyle(el).getPropertyValue('--zoom')))
    const initialZoom = await zoom()
    await keys.down('z')
    await page.mouse.click(675, 380)
    await keys.up('z')
    await expect.poll(zoom).toBeCloseTo(initialZoom * 2)
    await expect.poll(() => page.evaluate(() => window.canvasPageHarness.tool())).toBe('path')
    expect(await points()).toBe(2)
    await ctrl('z')
    await expect.poll(points).toBe(1)
    await command('Undo')
    await expect.poll(points).toBe(0)
    await ctrl('z')
    await palette('Undo')
    expect(await page.$eval(active, (el) => el.textContent)).toContain('No more points to undo')
    await keys.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    await command('Redo')
    await expect.poll(points).toBe(1)
    expect(requests).toEqual(['PATCH'])
    await keys.press('Escape')
    await expect.poll(points).toBe(0)
    await command('Undo')
    await expect.poll(() => requests).toEqual(['PATCH', 'PATCH'])
    expect(await selection()).toEqual(['card'])
  })
})
