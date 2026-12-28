import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame } from './canvasPageFixture'

const html = `<style>
  :root { --ink:#273581 }
  h2 { font:600 19px/1.4 Arial; color:#23211d }
  h2 { margin: 0 }
</style>
<article><h2 id="source" class="title print" style="font:italic 24px/1.1 Georgia;letter-spacing:-.02em;color:var(--ink)">Orchard in blue</h2></article>
<article><h2 id="first" class="print title" style="width:264px">Sun through glass</h2></article>
<article><h2 id="second" class="title print">Night bus</h2></article>
<article><h2 id="exception" class="title print">An exception</h2></article>
<article data-tondo-locked><h2 class="title print">Locked</h2></article>
<article data-tondo-instance="edition"><h2 class="title print">Linked</h2></article>
<article data-tondo-component="edition"><h2 class="title print">Main</h2></article>
<h2 class="title print" hidden>Hidden</h2>
<h2 class="title print"><em>Rich text</em></h2>
<h2 class="hero">Header</h2>`

const menu = '[role="dialog"][aria-label="Repeat style"]'
const trigger = 'button[aria-label="Repeat style"]'
const apply = `${menu} button::-p-text(Apply to)`

describe.skipIf(!findBrowserPath())('Repeat style', () => {
  const pages = pagePerTest()

  async function open(markup = html, touch = false) {
    const page = await pages.open()
    await page.setViewport({ width: touch ? 390 : 1100, height: touch ? 640 : 800, hasTouch: touch })
    const board = canvasFrame({ id: 'f', name: 'Print collection', x: 10, y: 30, width: 600, height: 560 })
    board.html = markup
    const saved: string[] = []
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (request.method() !== 'PATCH' || new URL(request.url()).pathname !== '/api/frames/f') return request.continue()
      const patch = JSON.parse(request.postData()!)
      if (patch.html) saved.push(patch.html)
      await request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...board, ...patch }),
      })
    })
    await page.goto(fixtureUrl('elementPanel.html'))
    await page.evaluate((board) => window.elementPanelHarness.seed(board), board)
    const frame = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    await frame.waitForSelector('#source')
    await page.evaluate(() => window.elementPanelHarness.select('#source'))
    await page.waitForSelector(trigger)
    const sizes = () =>
      frame.$$eval('#first,#second,#exception', (els) => els.map((el) => getComputedStyle(el).fontSize))
    const launch = async () => {
      await page.click(trigger)
      await page.waitForSelector(apply)
    }
    return { page, frame, saved, board, sizes, launch }
  }

  it('auditions just the differences, previews exceptions, cancels cleanly and saves a single reversible edit', async () => {
    const { page, frame, saved, sizes, launch } = await open()
    await page.focus(trigger)
    await page.keyboard.press('Enter')
    await expect.poll(sizes).toEqual(['24px', '24px', '24px'])
    expect(
      await page.$$eval('[role=dialog] input[type=checkbox]', (rows) =>
        rows.map((el) => el.getAttribute('aria-label')),
      ),
    ).toEqual(['Typography', 'Color', 'Sun through glass', 'Night bus', 'An exception'])
    expect(await frame.$eval('#second', (el) => el.getAttribute('style'))).toBeNull()
    await page.click(`${menu} [role=switch]`)
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    await page.click(`${menu} [role=switch]`)
    await expect.poll(sizes).toEqual(['24px', '24px', '24px'])
    await page.keyboard.press('Escape')
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Repeat style')
    expect(saved).toEqual([])
    await launch()
    await page.click('label:has([aria-label="An exception"])')
    await expect.poll(sizes).toEqual(['24px', '24px', '19px'])
    await page.click('label:has([aria-label="Color"])')
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('#first')!).color === 'rgb(35, 33, 29)')
    await page.click('label:has([aria-label="Color"])')
    await page.click(apply)
    await expect.poll(() => saved.length).toBe(1)
    expect(
      await frame.$eval('#first', (el) => {
        const { style } = el as HTMLElement
        return [style.width, style.lineHeight, style.letterSpacing, style.color, style.fontStyle, el.textContent]
      }),
    ).toEqual(['264px', '1.1', '-0.02em', 'var(--ink)', 'italic', 'Sun through glass'])
    expect(await frame.$eval('#exception', (el) => el.hasAttribute('style'))).toBe(false)
    expect(saved[0]?.match(/var\(--ink\)/g)).toHaveLength(3)
    await page.evaluate(() => window.elementPanelHarness.undo())
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    await page.evaluate(() => window.elementPanelHarness.redo())
    await expect.poll(sizes).toEqual(['24px', '24px', '19px'])
  })

  it('selects the checked layers with their source for ordinary multi-edit, discarding the preview', async () => {
    const { page, saved, launch, sizes } = await open()
    await launch()
    await page.click('label:has([aria-label="An exception"])')
    await page.click(`${menu} button::-p-text(Select together)`)
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    expect(await page.evaluate(() => window.elementPanelHarness.picked())).toEqual(['#first', '#second', '#source'])
    await page.waitForSelector('[aria-label="Font size"][placeholder="Mixed"]')
    expect(saved).toEqual([])
  })

  it('drops the preview on an agent edit and refuses to act on stale rows or after a permission change', async () => {
    const { page, saved, board, sizes, launch } = await open()
    await launch()
    await expect.poll(sizes).toEqual(['24px', '24px', '24px'])
    await page.evaluate((board) => window.elementPanelHarness.remote(board), {
      ...board,
      html: html.replace('Night bus', 'Night ferry'),
    })
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    await page.waitForSelector(`${menu} [role=alert]`)
    await page.click(`${menu} button::-p-text(Try again)`)
    await page.waitForSelector('[aria-label="Night ferry"]')
    await page.evaluate(() => {
      const state = window.commentPositionStore.getState()
      state.setCanvas({ ...state.canvas!, role: 'view' })
    })
    await page.waitForSelector(trigger, { hidden: true })
    await expect.poll(sizes).toEqual(['19px', '19px', '19px'])
    expect(saved).toEqual([])
  })

  it('keeps the previous edit separate, handles priority conflicts and refuses a changed live target', async () => {
    const { page, frame, saved, launch, sizes } = await open(
      html.replace('width:264px', 'width:264px;font-size:19px!important'),
    )
    await page.focus('input[aria-label="Letter spacing"]')
    await page.keyboard.press('ArrowDown')
    await launch()
    await page.waitForSelector(`${menu} [role=switch][disabled]`)
    await expect.poll(() => saved.length).toBe(1)
    expect(await sizes()).toEqual(['19px', '19px', '19px'])
    await page.click('label:has([aria-label="Sun through glass"])')
    await expect.poll(sizes).toEqual(['19px', '24px', '24px'])
    await frame.evaluate(() => document.querySelector('#second')!.setAttribute('data-tondo-locked', 'true'))
    await page.click(apply)
    await page.waitForSelector(`${menu} [role=alert]`)
    expect(await sizes()).toEqual(['19px', '19px', '19px'])
    expect(saved).toHaveLength(1)
  })

  it('preserves image content, crop and dimensions while sharing corners by touch in a narrow panel', async () => {
    const img = (id: string, radius: string) =>
      `<img class="art" id="${id}" alt="${id}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Ctitle%3E${id}%3C/title%3E%3C/svg%3E" style="width:120px;height:80px;object-fit:cover;border-radius:${radius}">`
    const { page, frame, saved } = await open(img('source', '18px') + img('first', '2px'), true)
    const before = await frame.$eval('#first', (el) => el.getAttribute('src'))
    await page.tap(trigger)
    await page.waitForSelector(apply)
    expect(
      await page.$eval(
        menu,
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
      ),
    ).toBe(true)
    await page.tap(apply)
    await expect.poll(() => saved.length).toBe(1)
    expect(
      await frame.$eval('#first', (el) => {
        const { style } = el as HTMLElement
        return [el.getAttribute('src'), style.width, style.height, style.objectFit, style.borderRadius]
      }),
    ).toEqual([before, '120px', '80px', 'cover', '18px'])
  })
})
