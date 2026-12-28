import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import type { Frame } from '../shared/types'

/* the part of tests/fixtures/elementPanel.html's harness this suite drives */
type Harness = {
  elementPanelHarness: {
    seed: (frame: Frame | Frame[]) => void
    select: (selector: string) => void
    undo: () => Promise<void>
  }
}

/* The Prototype tab of the element panel writes interactions into the frame
   HTML through the ordinary save path, one undo step per change. The panel
   updates before its PATCH reaches the interception handler, so each check
   waits for `saved` rather than reading it once the panel has changed. */
describe.skipIf(!findBrowserPath())('interactions panel', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  let saved: Frame

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(8_000)
    await page.setViewport({ width: 1000, height: 800 })
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (new URL(request.url()).pathname === '/api/frames/f' && request.method() === 'PATCH') {
        saved = { ...saved, ...JSON.parse(request.postData()!) }
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(saved) })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('elementPanel.html'))
    await page.waitForFunction(() => !!(window as unknown as Harness).elementPanelHarness)
    saved = {
      id: 'f',
      canvasId: 'c',
      name: 'Screen',
      x: 40,
      y: 60,
      width: 500,
      height: 400,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'Tester',
      html: '<!doctype html><html><head></head><body><button id="cta">Continue</button></body></html>',
    }
    await page.evaluate((frame) => (window as unknown as Harness).elementPanelHarness.seed(frame), saved)
    const iframe = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    await iframe.waitForSelector('#cta')
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#cta'))
  }, 60_000)

  it('adds, edits, undoes and removes an interaction', async () => {
    const tab = await page.waitForSelector('[role="tab"]::-p-text(Prototype)')
    await tab!.click()
    await page.locator('button[aria-label="Add interaction"]').click()
    await page.locator('[data-slot="popover-content"] button::-p-text(Add interaction)').click()
    await page.waitForFunction(() => !!document.querySelector('select[aria-label="Trigger 1"]'))
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-on="click"'))
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-action="back"'))

    await page.select('select[aria-label="Trigger 1"]', 'key')
    await page.waitForFunction(() => !!document.querySelector('input[aria-label="Key 1"]'))
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-on="key:ArrowRight"'))

    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.undo())
    await page.waitForFunction(() => !document.querySelector('input[aria-label="Key 1"]'))
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-on="click"'))

    await page.locator('button[aria-label="Remove interaction 1"]').click()
    await page.waitForFunction(() => !document.querySelector('select[aria-label="Trigger 1"]'))
    await vi.waitFor(() => expect(saved.html).not.toContain('data-tondo-'))
  })

  it('previews namesakes, cancels and then saves exactly the chosen destination by keyboard', async () => {
    const one = { ...saved, id: 'one', name: 'Checkout', x: 620 }
    const two = { ...one, id: 'two', x: 1200 }
    // Storage order deliberately differs from the order on the board.
    await page.evaluate((frames) => (window as unknown as Harness).elementPanelHarness.seed(frames), [saved, two, one])
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#cta'))
    await page.locator('[role="tab"]::-p-text(Prototype)').click()
    const add = 'button[aria-label="Add interaction"]'
    const target = 'button[aria-label="Target frame 1"]'
    await page.focus(add)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="combobox"]:focus')
    expect(await page.$$eval('[role="option"]', (els) => els.map((el) => el.getAttribute('data-value')))).toEqual([
      'one',
      'two',
    ])
    await page.keyboard.press('Escape')
    await page.waitForSelector(add + ':focus')
    expect(await page.$('[data-interactions]')).toBeNull()
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="combobox"]:focus')
    await page.keyboard.type('Checkout')
    await page.waitForSelector('[data-value="one"][aria-selected="true"]')
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector('[data-value="two"][aria-selected="true"]')
    await page.keyboard.press('Enter')
    await vi.waitFor(() => expect(saved.html).toContain('navigate:two'))
    expect(await page.$eval(target, (el) => el.textContent)).toContain('Page 1 · 3')
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.undo())
    await vi.waitFor(() => expect(saved.html).not.toContain('data-tondo-'))
  })

  it('keeps Back intact until a replacement is picked and prevents a second click action', async () => {
    saved = {
      ...saved,
      html: saved.html.replace('id="cta"', 'id="cta" data-tondo-on="click" data-tondo-action="back"'),
    }
    const target = { ...saved, id: 'details', name: 'Details', x: 620 }
    await page.evaluate((frames) => (window as unknown as Harness).elementPanelHarness.seed(frames), [saved, target])
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#cta'))
    await page.locator('[role="tab"]::-p-text(Prototype)').click()
    const field = 'select[aria-label="Action 1"]'
    await page.waitForSelector(field)
    await page.select(field, 'overlay')
    await page.waitForSelector('[role="combobox"]:focus')
    await page.keyboard.press('Escape')
    await page.waitForSelector(field + ':focus')
    expect(await page.$eval(field, (el) => (el as HTMLSelectElement).value)).toBe('back')
    expect(saved.html).toContain('data-tondo-action="back"')

    await page.locator('[aria-label="Add interaction"]').click()
    const popover = '[data-slot="popover-content"]'
    await page.waitForSelector(popover + ' select[aria-label="Trigger"]')
    expect(await page.$(popover + ' [role="option"]')).toBeNull()
    await page.select(popover + ' select[aria-label="Trigger"]', 'key')
    await page.select(popover + ' select[aria-label="Action"]', 'overlay')
    await page.locator(popover + ' [role="option"][data-value="details"]').click()
    await vi.waitFor(() => expect(saved.html).toContain('overlay:details'))
    expect(saved.html).toContain('key:ArrowRight')
    expect(saved.html).toContain('back')
  })

  it('repairs a missing destination without losing overlay settings, sibling actions or undo', async () => {
    const broken = saved.html.replace(
      'id="cta"',
      `id="cta" data-tondo-interactions='[{"on":"click","action":"overlay:gone","transition":"dissolve","duration":250,"closeOutside":false},{"on":"key:r","action":"back"}]'`,
    )
    saved = { ...saved, html: broken }
    const target = { ...saved, id: 'details', name: 'Order details', x: 620, html: '<body>Order</body>' }
    await page.evaluate((frames) => (window as unknown as Harness).elementPanelHarness.seed(frames), [saved, target])
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#cta'))
    await page.locator('[role="tab"]::-p-text(Prototype)').click()
    const button = 'button[aria-label="Target frame 1"]'
    await page.waitForSelector(button)
    expect(await page.$eval(button, (el) => el.textContent)).toContain('Missing frame (gone)')
    await page.click(button)
    await page.waitForSelector('[role="combobox"]:focus')
    await page.keyboard.type('Order')
    await page.keyboard.press('Enter')
    await vi.waitFor(() => expect(saved.html).toContain('overlay:details'))
    const actions = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return JSON.parse(doc.querySelector('#cta')!.getAttribute('data-tondo-interactions')!)
    }, saved.html)
    expect(actions).toMatchObject([
      { on: 'click', action: 'overlay:details', transition: 'dissolve', duration: 250, closeOutside: false },
      { on: 'key:r', action: 'back' },
    ])
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.undo())
    await vi.waitFor(() => expect(saved.html).toContain('overlay:gone'))
  })

  /* the canvas draws nothing for a hidden element's hotspot, so the panel is
     where its interactions are seen and edited, as in Figma */
  it('shows and edits the interactions of a hidden element', async () => {
    saved = {
      ...saved,
      html:
        '<!doctype html><html><head></head><body><button id="cta">Continue</button>' +
        '<div style="opacity:0"><button id="pick" data-tondo-on="click" data-tondo-action="back">Select file</button></div>' +
        '</body></html>',
    }
    await page.evaluate((frame) => (window as unknown as Harness).elementPanelHarness.seed(frame), saved)
    const iframe = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    await iframe.waitForSelector('#pick')
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#pick'))
    const tab = await page.waitForSelector('[role="tab"]::-p-text(Prototype)')
    await tab!.click()
    await page.waitForFunction(
      () => (document.querySelector('select[aria-label="Trigger 1"]') as HTMLSelectElement | null)?.value === 'click',
    )
    await page.select('select[aria-label="Trigger 1"]', 'key')
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-on="key:ArrowRight"'))
  })

  it('sets an overlay’s position, offset and close settings, one undo step each', async () => {
    const menu: Frame = {
      ...saved,
      id: 'menu',
      name: 'Menu',
      x: 700,
      width: 160,
      height: 120,
      html: '<!doctype html><html><head></head><body><p>Item</p></body></html>',
    }
    await page.evaluate((frames) => (window as unknown as Harness).elementPanelHarness.seed(frames), [saved, menu])
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.select('#cta'))
    const tab = await page.waitForSelector('[role="tab"]::-p-text(Prototype)')
    await tab!.click()
    await page.locator('button[aria-label="Add interaction"]').click()
    await page.locator('[role="option"][data-value="menu"]').click()
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-action="navigate:menu"'))

    await page.select('select[aria-label="Action 1"]', 'overlay')
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-action="overlay:menu"'))
    /* a centred overlay at its defaults writes no settings */
    expect(saved.html).not.toContain('data-tondo-overlay-')
    expect(
      await page.$eval('input[aria-label="Darken the background 1"]', (el) => (el as HTMLInputElement).checked),
    ).toBe(true)

    /* anchored: the backdrop follows the position's default, and the overlay opens below the button */
    await page.select('select[aria-label="Overlay position 1"]', 'anchor')
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-overlay-position="anchor"'))
    await vi.waitFor(() => expect(saved.html).toMatch(/data-tondo-overlay-offset="0,[1-9]\d*"/))
    expect(saved.html).not.toContain('data-tondo-overlay-backdrop')
    await page.waitForSelector('input[aria-label="Offset Y 1"]')

    await page.$eval('input[aria-label="Close when clicking outside 1"]', (el) => (el as HTMLInputElement).click())
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-overlay-close-outside="false"'))
    await page.$eval('input[aria-label="Darken the background 1"]', (el) => (el as HTMLInputElement).click())
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-overlay-backdrop="true"'))

    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.undo())
    await vi.waitFor(() => expect(saved.html).not.toContain('data-tondo-overlay-backdrop'))
    expect(saved.html).toContain('data-tondo-overlay-close-outside="false"')
    await page.evaluate(() => (window as unknown as Harness).elementPanelHarness.undo())
    await vi.waitFor(() => expect(saved.html).not.toContain('data-tondo-overlay-close-outside'))
    expect(saved.html).toContain('data-tondo-overlay-position="anchor"')

    /* swap keeps the settings */
    await page.select('select[aria-label="Action 1"]', 'swap-overlay')
    await vi.waitFor(() => expect(saved.html).toContain('data-tondo-action="swap-overlay:menu"'))
    expect(saved.html).toContain('data-tondo-overlay-position="anchor"')
  })
})
