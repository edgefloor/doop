import { describe, expect, it } from 'vitest'
import { withFrameTheme, type DesignToken } from '../shared/designTokens'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, frameBarrier, nextFrames, pagePerTest, screenshotPath, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const swatch = 'button[aria-label="Pick text color"]'
const dialog = '[role="dialog"][aria-label="Pick text color"]'
const opacity = 'input[aria-label="Text color opacity"]'
const copy = '<p id="copy" style="color:rgba(100,135,120,.8);opacity:.96">Take the coastal route</p>'
const card = `<body style="background:#eeeae2;font:16px/24px Arial">
  <article style="padding:24px;border-radius:18px;background:rgba(255,255,255,.7);opacity:.95">${copy}</article></body>`

describe.skipIf(!findBrowserPath())('text paint in the color picker', () => {
  const pages = pagePerTest()

  async function open(html: string) {
    const page = await pages.open()
    const saved: string[] = []
    const board = { ...canvasFrame({ id: 'f', name: 'Field notes', x: 0, y: 0, width: 420, height: 360 }), html }
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (request.method() !== 'PATCH' || new URL(request.url()).pathname !== '/api/frames/f') return request.continue()
      const patch = JSON.parse(request.postData()!)
      if (patch.html) saved.push(patch.html)
      await request.respond({ contentType: 'application/json', body: JSON.stringify({ ...board, ...patch }) })
    })
    await page.goto(fixtureUrl('elementPanel.html'))
    await page.evaluate((board) => window.elementPanelHarness.seed(board), board)
    const frame = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    await frame.waitForSelector('#copy')
    await page.evaluate(() => window.elementPanelHarness.select('#copy'))
    await page.waitForSelector(swatch)
    await page.focus(swatch)
    await page.keyboard.press('Enter')
    await page.waitForSelector(dialog)
    const reading = () => page.$eval(dialog, (el) => (el as HTMLElement).innerText)
    return { page, frame, board, saved, reading }
  }

  it('applies a suggestion by keyboard, retains both opacities and restores the reading on undo', async () => {
    const { page, frame, saved, reading } = await open(card)
    const initial = await reading()
    const spectrumTop = () => page.$eval('.fill-picker', (el) => el.getBoundingClientRect().top)
    await nextFrames(page)
    const top = await spectrumTop()
    expect(initial).toContain('Below AA')
    expect(initial).toContain('4.5:1')
    expect(await page.$eval(opacity, (el) => (el as HTMLInputElement).value)).toBe('80')
    await page.focus(opacity)
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/Use #[0-9A-F]{6}/)
    await page.keyboard.press('Enter')
    await expect.poll(reading).toContain('Meets AA')
    await expect.poll(() => saved.length).toBe(1)
    expect(await reading()).toContain('Effective background')
    expect(await spectrumTop()).toBe(top)
    expect(await frame.$eval('#copy', (el) => getComputedStyle(el).color)).toMatch(/^rgba\(.*0\.8\)$/)
    expect(await frame.$eval('#copy', (el) => getComputedStyle(el).opacity)).toBe('0.96')
    await page.evaluate(() => window.elementPanelHarness.undo())
    await expect.poll(reading).toBe(initial)
    await page.evaluate(() => window.elementPanelHarness.redo())
    await expect.poll(reading).toContain('Meets AA')
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    // Radix restores focus on the next task after the dialog unmounts.
    await page.waitForSelector(swatch + ':focus')
    expect(await page.evaluate(() => window.elementPanelHarness.picked())).toEqual(['#copy'])
  })

  it('rechecks a changed theme and font size, and withdraws a result on an image or transparent canvas', async () => {
    const html = `<html><style>body{background:var(--paper, white)}p{font:16px/2 Arial;color:#777}</style>
      <body><p id="copy">Take the coastal route</p></body></html>`
    const { page, board, reading, saved } = await open(html)
    const change = (next: string) =>
      page.evaluate((frame) => window.elementPanelHarness.remote(frame), { ...board, html: next })
    await page.evaluate(() => {
      const fixture = window as unknown as { elementPanelHarness: { tokens: (tokens: DesignToken[]) => void } }
      fixture.elementPanelHarness.tokens([
        {
          name: '--paper',
          type: 'color',
          value: 'white',
          themes: { dark: 'black' },
          order: 0,
          updatedAt: 0,
          updatedBy: 'Tester',
        },
      ])
    })
    expect(await reading()).toContain('4.48:1')
    expect(await reading()).toContain('Below AA')
    await change(withFrameTheme(html, 'dark'))
    await expect.poll(reading).toContain('Meets AA')
    await change(html.replace('16px', '24px'))
    await expect.poll(reading).toContain('Large text needs 3:1')
    expect(await reading()).toContain('Meets AA')
    await change(html.replace('var(--paper, white)', 'linear-gradient(white,black)'))
    await expect.poll(reading).toContain('Contrast unavailable')
    expect(await reading()).not.toContain(':1')
    await change(html)
    await expect.poll(reading).toContain('Below AA')
    await change(html.replace('var(--paper, white)', 'transparent'))
    await expect.poll(reading).toContain('Contrast unavailable')
    expect(saved).toEqual([])
  })

  it.each([
    'p { font-size:24px } p::first-line { font-size:16px }',
    'p { font:bold 20px Arial } p::first-line { font-weight:400 }',
    'p { font-size:24px } p::first-letter { font-size:16px }',
  ])('withholds AA for mixed text sizes or weights in %s', async (css) => {
    const { reading } = await open(`<style>body{background:white;color:#888}${css}</style><p id="copy">Trail notes</p>`)
    expect(await reading()).toContain('Contrast unavailable')
    expect(await reading()).not.toContain('Meets AA')
  })

  it.each([
    '<p id="copy" style="-webkit-text-fill-color:#777">',
    '<style>p{-webkit-text-fill-color:#777}</style><p id="copy">',
    '<style>:scope p{-webkit-text-fill-color:#777}</style><p id="copy">',
    '<style>body{-webkit-text-fill-color:#777}</style><p id="copy">',
    '<style>@media screen { p::first-letter{-webkit-text-fill-color:#777} }</style><p id="copy">',
  ])('offers no replacement when markup fixes the glyph fill to the current ink in %s', async (markup) => {
    const { reading } = await open(`<style>body{background:white;color:#777}</style>${markup}Trail notes</p>`)
    expect(await reading()).toContain('4.48:1')
    expect(await reading()).not.toContain('Use #')
  })

  it.each(['::first-line', '::first-letter'])(
    'keeps the reading without suggesting an ineffective edit for %s',
    async (pseudo) => {
      const { page, frame, reading } = await open(
        `<style>body{background:white}p,p${pseudo}{color:#777}</style><p id="copy">Trail notes</p>`,
      )
      const initial = await reading()
      if (pseudo === '::first-line') await page.screenshot({ path: screenshotPath('tondo-first-line.png') })
      // Changing only the ordinary color cannot fix this run.
      const ink = await frame.$eval(
        '#copy',
        (el, pseudo) => {
          ;(el as HTMLElement).style.color = '#767676'
          return getComputedStyle(el, pseudo).color
        },
        pseudo,
      )
      expect(ink).toBe('rgb(119, 119, 119)')
      expect(initial).toContain('4.48:1')
      expect(initial).not.toContain('Use #')
    },
  )

  it.each(['::first-line', '::first-letter'])('respects the stylesheet scope of %s', async (pseudo) => {
    const { reading } = await open(
      `<style>body{background:white}p,:scope p${pseudo}{color:#777}</style><p id="copy">Trail notes</p>`,
    )
    expect(await reading()).toContain('4.48:1')
    expect(await reading()).not.toContain('Use #')
  })

  it('still suggests an edit when a fixed first line belongs to an unrelated element', async () => {
    const { reading } = await open(
      '<style>body{background:white}p,aside::first-line{color:#777}</style><p id="copy">Trail notes</p>',
    )
    expect(await reading()).toContain('Use #767676')
  })

  it('keeps inherited ink when the opacity arrow cannot increase the value', async () => {
    const { page, frame, saved } = await open(
      '<style>body{background:white;color:#777}.night{color:white;background:black}</style><p id="copy">Trail notes</p>',
    )
    await page.focus(opacity)
    await page.keyboard.press('ArrowUp')
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ type: 'tondo:settle', reqId: -1 }, '*'),
    )
    await frameBarrier(page)
    expect(await frame.$eval('#copy', (el) => (el as HTMLElement).style.color)).toBe('')
    await frame.evaluate(() => document.body.classList.add('night'))
    expect(await frame.$eval('#copy', (el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)')
    expect(saved).toEqual([])
  })

  it('does not offer a fixed-background suggestion when the surface follows currentColor', async () => {
    const { reading, saved } = await open(
      '<body style="background:white"><p id="copy" style="background:currentColor;color:#777">Hidden trail</p></body>',
    )
    expect(await reading()).toContain('1:1')
    expect(await reading()).not.toContain('Use #')
    expect(saved).toEqual([])
  })

  it('retains the original alpha when typing hex and keeps a keyboard color edit on the selected layer', async () => {
    const { page, frame, reading } = await open(card)
    await page.$eval('input[aria-label="Hex color"]', (el) => (el as HTMLInputElement).select())
    await page.keyboard.type('284333')
    await page.keyboard.press('Enter')
    const ink = () => frame.$eval('#copy', (el) => getComputedStyle(el).color)
    await expect.poll(ink).toBe('rgba(40, 67, 51, 0.8)')
    await expect.poll(reading).toContain('Meets AA')
    await page.focus(opacity)
    await page.keyboard.press('ArrowDown')
    await expect.poll(ink).toBe('rgba(40, 67, 51, 0.79)')
    expect(await page.evaluate(() => window.elementPanelHarness.picked())).toEqual(['#copy'])
  })

  it('undoes from the open picker on the canvas and rechecks the layer after a return', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    await openCanvasPage(page, [
      {
        ...canvasFrame({ id: 'f', name: 'Itinerary', x: 0, y: 0, width: 360, height: 240 }),
        html: '<body style="background:white;font:16px/24px Arial"><p id="a" style="color:#777">Trail notes</p><p id="b" style="background:linear-gradient(black,white)">Coastal route</p></body>',
      },
    ])
    await page.click('[data-row-key="f"]')
    await page.click('[data-row-key="f|#a"]')
    await page.waitForSelector(swatch)
    await page.click(swatch)
    await page.waitForSelector(opacity)
    await page.focus(opacity)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    const reading = () => page.$eval(dialog, (el) => el.textContent)
    await expect.poll(reading).toContain('Meets AA')
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    await expect.poll(reading).toContain('Below AA')
    await page.keyboard.press('Escape')
    await page.click('[data-row-key="f|#b"]')
    await page.waitForSelector(swatch + ':not([inert] *)')
    await page.click(swatch)
    await expect.poll(reading).toContain('Contrast unavailable')
    await page.keyboard.press('Escape')
    await page.click('[data-row-key="f|#a"]')
    await expect.poll(() => page.evaluate(() => document.body.innerText)).toContain('4.48:1')
  })

  async function phonePicker() {
    const page = await pages.open()
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [
      {
        ...canvasFrame({ id: 'flyer', name: 'Guide', x: 0, y: 0, width: 300, height: 440 }),
        html: '<body style="margin:0;padding:170px 20px;background:white"><p style="font:16px/60px Arial;color:rgba(0,0,0,.4)">Mendocino headlands</p></body>',
      },
    ])
    await waitForFrameZoom(page, 1)
    await frameBarrier(page)
    const point = await page.$eval('[data-frame-surface]', (el) => {
      const box = el.getBoundingClientRect()
      return { x: box.x + box.width / 3, y: box.y + box.height / 2 }
    })
    await page.touchscreen.tap(point.x, point.y)
    const panel = 'section[aria-label="Element properties"]'
    const edit = panel + ' button[aria-expanded]:not([aria-haspopup])'
    await page.waitForSelector(edit)
    await page.tap(edit)
    const pick = panel + ' button[aria-label="Pick color"]'
    await page.waitForSelector(pick)
    await page.tap(pick)
    await page.waitForSelector(opacity)
    return { page, panel }
  }

  it('commits a phone opacity scrub once and restores the starting ink with one Undo', async () => {
    const { page, panel } = await phonePicker()
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/flyer')
        writes.push(request.postData() ?? '')
    })
    const handle = (await page.waitForSelector(`label:has(${opacity}) [data-scrub]`))!
    await handle.scrollIntoView()
    const box = (await handle.boundingBox())!
    const x = Math.round(box.x + box.width / 2)
    const y = Math.round(box.y + box.height / 2)
    const finger = await page.touchscreen.touchStart(x, y)
    for (const dx of [6, 12, 18, 24]) await finger.move(x - dx, y)
    await frameBarrier(page)
    expect(writes).toEqual([])
    await finger.end()
    await expect.poll(() => writes.length).toBe(1)
    const value = () => page.$eval(opacity, (el) => (el as HTMLInputElement).value)
    await expect.poll(value).toBe('16')
    await page.screenshot({ path: screenshotPath('tondo-text-scrub.png') })
    const undo = panel + ' [aria-label="Undo"]:enabled'
    await page.waitForSelector(undo)
    await page.tap(undo)
    await expect.poll(value).toBe('40')
    await expect.poll(() => writes.length).toBe(2)
    await page.screenshot({ path: screenshotPath('tondo-text-scrub-undo.png') })
  })

  it('keeps translucent text editable on a phone when opacity alone prevents AA', async () => {
    const { page, panel } = await phonePicker()
    const content = () => page.$eval(panel, (el) => (el as HTMLElement).innerText)
    await expect.poll(content).toContain('Increase opacity')
    await page.$eval(opacity, (el) => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: screenshotPath('tondo-text-opacity.png') })
    expect(await content()).not.toContain('Use #')
    await page.$eval(opacity, (el) => (el as HTMLInputElement).select())
    await page.keyboard.type('100')
    await page.keyboard.press('Enter')
    await expect.poll(content).toContain('Meets AA')
    expect(await page.$eval(opacity, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: screenshotPath('tondo-text-opaque.png') })
    for (const format of ['RGB', 'HSL']) {
      await page.tap('[aria-label="Color format"]')
      await (await page.waitForSelector(`[role="option"] ::-p-text(${format})`))!.tap()
      await page.waitForSelector('[role="listbox"]', { hidden: true })
      expect(
        await page.$$eval(`${panel} input`, (inputs) => inputs.every((el) => el.scrollWidth <= el.clientWidth)),
      ).toBe(true)
      expect(await page.$eval(panel, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
  })
})
