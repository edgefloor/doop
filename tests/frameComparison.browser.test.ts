import type { Page } from 'puppeteer-core'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const frames = [
  { id: 'sun', width: 720, height: 960, x: -640, y: 495 },
  { id: 'metal', width: 800, height: 1000, x: 900, y: -700 },
  { id: 'flower', width: 850, height: 850, x: 2360, y: 870 },
].map((box, i) => ({
  ...canvasFrame({ ...box, name: 'Afterlight' }),
  html: `<body style="margin:0;background:hsl(${i * 100} 50% 50%)"><h1>${box.id}</h1></body>`,
}))

const dialog = '[data-slot="modal"][data-state="open"]'
const action = (label: string) => `${dialog} button[aria-label="${label}"]`
const compare = 'button[aria-label="Compare frames"]'
const preview = (letter: string) => `${dialog} iframe[title^="${letter} · "]`

async function selectAll(page: Page) {
  await page.keyboard.down('Control')
  await page.keyboard.press('a')
  await page.keyboard.up('Control')
}

async function openByKey(page: Page) {
  await page.keyboard.down('Shift')
  await page.keyboard.press('Digit3')
  await page.keyboard.up('Shift')
  await page.waitForSelector(preview('A'), { visible: true })
}

function selection(page: Page) {
  return page.evaluate(() => ({
    ids: window.canvasPageHarness.selectedIds(),
    tool: window.canvasPageHarness.tool(),
    camera: document.querySelector<HTMLElement>('.world')?.style.transform,
  }))
}

describe.skipIf(!findBrowserPath())('comparing live frames', () => {
  const pages = pagePerTest()

  it('fits scattered artwork, inspects it together and leaves the original selection and camera intact', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1520, height: 940 })
    await openCanvasPage(page, frames)
    expect(await page.$(compare)).toBeNull()
    await selectAll(page)
    await page.waitForSelector(compare)
    const before = await selection(page)
    await page.click(compare)
    await page.waitForFunction(
      (selector) => (document.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 430,
      {},
      preview('B'),
    )
    const art = await page.$$(dialog + ' iframe')
    expect(art).toHaveLength(3)
    const middle = await art[1]!.contentFrame()
    await middle!.waitForSelector('h1')
    expect(await middle!.evaluate(() => document.querySelector('h1')?.textContent)).toBe('metal')
    await page.click(action('Zoom in · B'))
    await page.waitForFunction(
      (selector) => Math.abs((document.querySelector(selector)?.getBoundingClientRect().width ?? 0) - 800) < 0.01,
      {},
      preview('B'),
    )
    const lefts = () =>
      page.$$eval('[data-slot=modal] iframe', (list) => list.map((el) => el.getBoundingClientRect().left))
    const start = await lefts()
    const area = (await (await page.$(action('Zoom to fit · B')))!.boundingBox())!
    await page.mouse.move(area.x + 180, area.y + 100)
    await page.mouse.down()
    await page.mouse.move(area.x + 100, area.y + 100, { steps: 4 })
    await page.mouse.up()
    await page.waitForFunction(
      (x) => document.querySelector('[data-slot=modal] iframe')!.getBoundingClientRect().left < x,
      {},
      start[0]!,
    )
    const end = await lefts()
    expect(end.every((x, i) => x < start[i]!)).toBe(true)
    await page.keyboard.press('b')
    await page.waitForSelector(preview('A'), { hidden: true })
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector(preview('C'), { visible: true })
    await page.keyboard.press('0')
    await page.waitForSelector(preview('A'), { visible: true })
    expect(await art[1]!.contentFrame()).toBe(middle)
    await page.keyboard.press('r')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    expect(await selection(page)).toEqual(before)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('metal'))).toBe(frames[1]!.html)

    // On resize a desktop panel can become a modal sheet. It must not
    // take either input or focus from the comparison that's already up.
    await openByKey(page)
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForFunction(
      () => window.innerWidth === 390 && document.querySelectorAll('[role=dialog]').length === 1,
    )
    await page.click(action('View B alone'))
    await page.waitForSelector(preview('C'), { hidden: true })
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Show C on canvas')
    await page.keyboard.press('Enter')
    await page.waitForSelector(dialog, { hidden: true })
    expect((await selection(page)).ids).toEqual(['flower'])
  })

  it('keeps the letters when a peer changes or removes a design and reveals the intended original', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await openCanvasPage(page, frames)
    await selectAll(page)
    await page.click('[data-row-key="metal"]', { button: 'right' })
    await page.locator('[role=menuitem]::-p-text(Compare frames)').click()
    await page.waitForSelector(preview('B'), { visible: true })
    await page.evaluate(() =>
      window.canvasPageHarness.patchFrame('metal', {
        name: 'Revised',
        width: 600,
        html: '<body><h2>Latest</h2></body>',
      }),
    )
    const updated = await page.waitForSelector(dialog + ' iframe[title="B · Revised"]')
    await (await updated!.contentFrame())!.waitForSelector('h2')
    await page.evaluate((frames) => window.canvasPageHarness.seed(frames), frames.slice(1))
    await page.waitForSelector(preview('A'), { hidden: true })
    expect(await page.$(action('Show A on canvas'))).toBeNull()
    await page.click(action('Show B on canvas'))
    await page.waitForSelector(dialog, { hidden: true })
    expect((await selection(page)).ids).toEqual(['metal'])
    await page.waitForFunction(() => {
      const rect = document.querySelector('[data-frame-home="metal"]')?.getBoundingClientRect()
      const tools = document.querySelector('[aria-label="Canvas tools"]')!.getBoundingClientRect()
      const account = document.querySelector('[aria-label="Account"]')!.getBoundingClientRect()
      return rect && rect.width > 350 && rect.left > tools.right && rect.right < account.left
    })
  })

  it('gives readers a narrow comparison and a way back without changing their permissions', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 375, height: 740, hasTouch: true, isMobile: true })
    await openCanvasPage(page, frames, '', { role: 'view' })
    await selectAll(page)
    await openByKey(page)
    await page.waitForFunction(() => {
      const rects = [...document.querySelectorAll('[data-slot=modal] iframe')].map((e) => e.getBoundingClientRect())
      return (
        rects.length === 3 &&
        rects.every(
          (r, i) => r.width > 100 && r.left > 0 && r.right < innerWidth && (!i || rects[i - 1]!.bottom < r.top),
        )
      )
    })
    await page.tap(action('View C alone'))
    await page.waitForFunction(
      (selector) => (document.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 300,
      {},
      preview('C'),
    )
    await page.tap(action('Show C on canvas'))
    await page.waitForSelector(dialog, { hidden: true })
    expect((await selection(page)).ids).toEqual(['flower'])
    expect(await page.$('button[aria-label="Unlock"]')).toBeNull()
    expect(await page.$('[data-slot="panel"] input')).toBeNull()
    await page.evaluate(() => window.canvasPageHarness.patchFrame('flower', { html: '<body><p>Late bloom</p></body>' }))
    await page.tap('[aria-label="Zoom level"]')
    await page.locator('[role=menuitem]::-p-text(Compare again)').click()
    const flower = await page.waitForSelector(preview('C'))
    await (await flower!.contentFrame())!.waitForSelector('p')
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    expect((await selection(page)).ids).toEqual(['flower'])
  })
})
