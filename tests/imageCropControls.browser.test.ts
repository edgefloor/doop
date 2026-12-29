import type { BoundingBox, Page } from 'puppeteer-core'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { nextFrames, pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'
import sharp from 'sharp'

// Compare the red lookout inside the actual painting, including the frame
// beneath the crop overlay after Save. Ignore the dashed edge and grips.
async function lookout(page: Page, box: BoundingBox) {
  await nextFrames(page)
  const clip = { x: box.x + 4, y: box.y + 4, width: box.width - 8, height: box.height - 8 }
  // The crop is already visible. Capturing beyond the viewport can briefly
  // resize Chromium to 1×1 and trigger a canvas refit before the next press.
  const png = await page.screenshot({ clip, captureBeyondViewport: false })
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let x = 0
  let y = 0
  let count = 0
  for (let i = 0; i < data.length; i += 3) {
    if (data[i]! < 235 || data[i + 1]! > 60 || data[i + 2]! > 90) continue
    x += (i / 3) % info.width
    y += Math.floor(i / 3 / info.width)
    count++
  }
  expect(count).toBeGreaterThan(10)
  return { x: x / count, y: y / count }
}

describe.skipIf(!findBrowserPath())('crop controls on the canvas', () => {
  const pages = pagePerTest()

  async function open(width: number) {
    const page = await pages.open()
    page.setDefaultTimeout(5000)
    await page.setViewport({ width, height: 820, hasTouch: width < 600, isMobile: width < 600 })
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/f')
        writes.push(request.postData()!)
    })
    const board = canvasFrame({ id: 'f', name: 'Field notes', x: 40, y: 30, width: 440, height: 400 })
    async function scene(tall: boolean) {
      const w = tall ? 360 : 1260
      const h = tall ? 1260 : 360
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        <rect width="100%" height="100%" fill="#225768"/>
        <g transform="translate(${w / 2} ${h / 2})">
          <circle cx="8" cy="-55" r="44" fill="#ffb02e"/>
          <path d="M-700 80L-300 -43L-80 20L70 -19L300 70L700 -100V700H-700" fill="#5e9886"/>
          <path d="M-700 155L-200 58L-85 -45L55 55L220 -18L700 65V700H-700" fill="#153547"/>
          <path d="M-85 -45L-45 -16L-73 -23L-85 -16L-102 -21Z" fill="#fffdf3"/>
          <path d="M24 64V20H37V64Z" fill="#ff263d"/>
          <path d="M20 20L30 10L41 20Z" fill="white"/>
        </g></svg>`
      const png = await sharp(Buffer.from(svg)).png().toBuffer()
      return 'data:image/png;base64,' + png.toString('base64')
    }
    board.html = `<!doctype html><body style="margin:0;padding:20px;background:#fffcf5;color:#153547">
      <small style="font:11px system-ui;letter-spacing:3px">FIELD NOTES &nbsp; / &nbsp; 07</small>
      <div style="font:42px Georgia;margin-bottom:14px">The last light</div>
      <img id="wide" src="${await scene(false)}" style="position:absolute;left:20px;top:104px;width:180px;height:236px;object-fit:cover">
      <img id="tall" src="${await scene(true)}" style="position:absolute;left:214px;top:104px;width:206px;height:132px;object-fit:cover">
      <div style="position:absolute;left:214px;top:250px;font:italic 20px Georgia">On the ridge,<br>before nightfall.</div>
      </body>`
    await openCanvasPage(page, [board])
    await waitForFrameZoom(page, 1)
    const frame = (await (await page.waitForSelector('iframe[title="Field notes"]'))!.contentFrame())!
    await frame.waitForFunction(
      () => Array.from(document.images).every((i) => i.naturalWidth > 0) && document.images.length === 2,
    )
    const surface = (await (await page.waitForSelector('[data-frame-surface]'))!.boundingBox())!
    const scale = surface.width / board.width
    async function crop(tall = false) {
      const x = Math.round(surface.x + (tall ? 310 : 110) * scale)
      const y = Math.round(surface.y + 176 * scale)
      await page.mouse.click(x, y, { count: 2 })
      await page.waitForSelector('[data-crop-box]')
      await nextFrames(page)
      return { x, y }
    }
    return { page, frame, crop, writes, scale }
  }
  const slider = '[data-crop-editor] input[type="range"]'
  const field = '[data-crop-editor] [data-field] input'
  const save = '[data-crop-editor] button:last-child'
  const bar = '[data-crop-editor][role="group"]'

  it('keeps canvas edits including Paste to Replace away from a standalone crop', async () => {
    const page = await pages.open()
    page.setDefaultTimeout(5000)
    await page.setViewport({ width: 1440, height: 820 })
    const source = canvasFrame({ id: 'source', name: 'Source', x: 0, y: 0, width: 200, height: 200 })
    const shell = canvasFrame({ id: 'photo', name: 'Photo', x: 250, y: 0, width: 300, height: 200 })
    const src =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="100%" height="100%" fill="teal"/></svg>',
      )
    shell.html = `<!doctype html><html style="width:100%;height:100%"><body data-tondo-canvas-element="true" style="margin:0;width:100%;height:100%"><img data-tondo-drawing="image" src="${src}" style="position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover"></body>`
    await openCanvasPage(page, [source, shell])
    await waitForFrameZoom(page, 2)
    const photo = (await page.waitForSelector('iframe[title="Photo"]'))!
    await (await photo.contentFrame())!.waitForFunction(() => document.images[0]?.naturalWidth === 600)
    await page.locator('[data-frame-title]').click()
    // Copy through the real handler without writing the system clipboard.
    const copied = await page.evaluate(() => {
      // The fixture returns an empty object for POST. A completed replacement needs a frame.
      const request = window.fetch
      window.fetch = async (input, init) => {
        const response = await request(input, init)
        if (init?.method !== 'POST' || !response.url.endsWith('/api/canvases/c/frames')) return response
        return Response.json({ ...JSON.parse(String(init.body)), id: 'copy', updatedAt: 1 })
      }
      const data = new DataTransfer()
      document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
      return data.getData('text/plain')
    })
    expect(copied).toBeTruthy()
    await page.click('::-p-text(Photo)')
    await page.locator('[data-frame-surface]:has(iframe[title="Photo"])').click({ count: 2 })
    await page.waitForSelector('[data-crop-box]')
    await page.keyboard.press('ArrowRight')
    expect(await page.$eval(bar, (el) => el === document.activeElement)).toBe(true)
    const edits: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (request.method() !== 'GET' && (path.startsWith('/api/frames/') || path === '/api/canvases/c/frames'))
        edits.push(request.method() + ' ' + path)
    })
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    const replace = async () => {
      await page.keyboard.down(mod)
      await page.keyboard.down('Shift')
      await page.keyboard.press('r')
      await page.keyboard.up('Shift')
      await page.keyboard.up(mod)
    }
    await replace()
    await nextFrames(page)
    expect(edits).toEqual([])
    await page.keyboard.down(mod)
    await page.keyboard.press('d')
    await page.keyboard.down('Shift')
    await page.keyboard.press('l')
    await page.keyboard.up('Shift')
    await page.keyboard.up(mod)
    await page.evaluate((token) => {
      const data = new DataTransfer()
      data.setData('text/plain', token)
      for (const type of ['paste', 'cut']) {
        document.activeElement!.dispatchEvent(
          new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data }),
        )
      }
    }, copied)
    await nextFrames(page)
    expect(edits).toEqual([])
    expect(await page.$('[data-crop-box]')).toBeTruthy()
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-crop-box]', { hidden: true })
    // With crop closed, the same shortcut reaches the canvas with the copied frame.
    await replace()
    await expect.poll(() => edits).toContain('DELETE /api/frames/photo')
  })

  it('restores the zoom focal point on redo even when zooming out clamped the vertical pan', async () => {
    const { page, crop, writes } = await open(1440)
    const { x, y } = await crop()
    const zoom = async (value: string) => {
      await page.click(field, { count: 3 })
      await page.keyboard.type(value)
      await page.keyboard.press('Enter')
      await nextFrames(page)
    }
    const position = () =>
      page.$eval('[data-crop-faded]', (el) => {
        const { x, y } = el.getBoundingClientRect()
        return { x, y }
      })
    const opening = await position()
    await zoom('200')
    const centered = await position()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 42, y + 32, { steps: 3 })
    await page.mouse.up()
    await nextFrames(page)
    const panned = await position()
    expect(panned.y - centered.y).toBeCloseTo(32, 0)
    await zoom('100')
    const clamped = await position()
    expect(clamped.x).not.toEqual(opening.x)
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    expect(await position()).toEqual(opening)
    await page.keyboard.press('y')
    expect(await position()).toEqual(clamped)
    await page.keyboard.up('Control')
    await zoom('200')
    expect(await position()).toEqual(panned)
    expect(writes).toEqual([])
  })

  it('cycles Tab through crop controls and protects the canvas if another button gains focus', async () => {
    const { page, crop, writes } = await open(1440)
    await crop()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-crop-box]', { hidden: true })
    await expect.poll(() => writes.length).toBe(1)
    await crop()
    const offset = () => page.$eval('[data-crop-faded]', (el) => el.getBoundingClientRect().x)
    const start = await offset()
    await page.keyboard.press('ArrowRight')
    await page.focus(save)
    await page.keyboard.press('Tab')
    expect(await page.$eval(slider, (el) => el === document.activeElement)).toBe(true)
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    expect(await page.$eval(save, (el) => el === document.activeElement)).toBe(true)

    // A programmatic focus change can bypass Tab without an outside pointerdown.
    const outside = await page.evaluate(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('button:enabled')].find(
        (el) => !el.closest('[data-crop-editor]') && el.getClientRects().length > 0,
      )
      button?.focus()
      return document.activeElement === button
    })
    expect(outside).toBe(true)
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    expect(await offset()).toBe(start)
    await page.keyboard.press('Delete')
    await nextFrames(page)
    expect(await page.$('[data-crop-box]')).toBeTruthy()
    expect(writes).toHaveLength(1)
  })

  it('keeps redo after a new pan is interrupted by a second finger', async () => {
    const { page, crop, writes } = await open(320)
    const { x, y } = await crop()
    const offset = () => page.$eval('[data-crop-faded]', (el) => el.getBoundingClientRect().x)
    const start = await offset()
    const pan = await page.touchscreen.touchStart(x, y)
    await pan.move(x + 18, y)
    await pan.end()
    await nextFrames(page)
    const draft = await offset()
    expect(draft).toBeCloseTo(start + 18, 0)
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    expect(await offset()).toBe(start)
    const interruptPan = async () => {
      const before = await offset()
      const first = await page.touchscreen.touchStart(x, y)
      await first.move(x - 32, y)
      await nextFrames(page)
      expect(await offset()).toBeCloseTo(before - 32, 0)
      const second = await page.touchscreen.touchStart(x + 80, y - 150)
      await first.end()
      await second.end()
      await nextFrames(page)
    }
    await interruptPan()
    expect(await offset()).toBe(start)
    await page.keyboard.down('Control')
    await page.keyboard.press('y')
    await page.keyboard.up('Control')
    expect(await offset()).toBe(draft)

    // At minimum zoom the image cannot pan vertically. A cancelled pan there
    // must keep the vertical focal point for the next zoom in.
    const top = () => page.$eval('[data-crop-faded]', (el) => el.getBoundingClientRect().y)
    await page.focus(slider)
    await page.keyboard.press('PageUp')
    const vertical = await page.touchscreen.touchStart(x, y)
    await vertical.move(x, y + 15)
    await vertical.end()
    await nextFrames(page)
    const panned = await top()
    await page.focus(slider)
    await page.keyboard.press('Home')
    await interruptPan()
    await page.focus(slider)
    await page.keyboard.press('PageUp')
    await nextFrames(page)
    expect(await top()).toBeCloseTo(panned, 0)
    expect(writes).toEqual([])
  })

  it.each([1440, 320])(
    'keeps adjustments in the crop until saved at %i px',
    async (width) => {
      const { page, crop, writes, scale, frame } = await open(width)
      const position = (selector: string) => page.$eval(selector, (el) => el.getBoundingClientRect().x)
      const picture = '[data-crop-faded]'
      const surface = '[data-frame-surface]'
      const close = () => page.waitForSelector('[data-crop-box]', { hidden: true })
      const start = await position(surface)
      const { x, y } = await crop()
      const left = await position(picture)
      const bounds = (await (await page.$(bar))!.boundingBox())!
      expect(bounds.x).toBeGreaterThan(0)
      expect(bounds.x + bounds.width).toBeLessThan(width)

      if (width < 600) {
        const finger = await page.touchscreen.touchStart(x, y)
        await finger.move(x + 18, y)
        await finger.end()
      } else {
        await page.keyboard.press('ArrowRight')
        await page.mouse.click(x, y)
        expect(await position(picture)).toBeCloseTo(left + scale, 0)
        await page.keyboard.down('Shift')
        await page.keyboard.press('ArrowRight')
        await page.keyboard.up('Shift')
      }
      await nextFrames(page)
      expect(await position(picture)).toBeCloseTo(left + (width < 600 ? 18 : 11 * scale), 0)
      expect(await position(surface)).toBe(start)
      if (width < 600) {
        const first = await page.touchscreen.touchStart(x, y)
        const second = await page.touchscreen.touchStart(x + 80, y - 150)
        await second.end()
        await first.end()
        await page.tap('[data-crop-editor] button:first-of-type')
      } else {
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Tab')
        expect(await page.$eval(slider, (el) => el === document.activeElement)).toBe(true)
        await page.keyboard.press('PageUp')
        await page.keyboard.press('Escape')
      }
      await close()
      await nextFrames(page)
      expect(writes).toEqual([])
      expect(await position(surface)).toBe(start)

      await crop()
      await page.focus(slider)
      await page.keyboard.press('End')
      await nextFrames(page)
      expect(
        await page.$eval(field, (el) => [(el as HTMLInputElement).value, el.scrollWidth <= el.clientWidth]),
      ).toEqual(['2000', true])
      await page.keyboard.press('Home')
      await page.keyboard.press('PageUp')
      await page.keyboard.press('PageUp')
      await nextFrames(page)
      expect(await page.$eval(field, (el) => (el as HTMLInputElement).value)).toBe('182')
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 15, y + 6, { steps: 3 })
      await page.mouse.up()
      const box = (await (await page.$('[data-crop-box]'))!.boundingBox())!
      const mark = await lookout(page, box)
      const sameMark = async () => {
        const point = await lookout(page, box)
        expect(Math.abs(point.x - mark.x)).toBeLessThan(2)
        expect(Math.abs(point.y - mark.y)).toBeLessThan(2)
      }
      const preview = await position(picture)
      const chord = async (key: 'z' | 'y') => {
        await page.keyboard.down('Control')
        await page.keyboard.press(key)
        await page.keyboard.up('Control')
      }
      await chord('z')
      expect(await position(picture)).toBeCloseTo(left, 0)
      await chord('y')
      expect(await position(picture)).toBeCloseTo(preview, 0)
      if (width < 600) await page.tap(save)
      else await page.keyboard.press('Enter')
      await close()
      await frame.waitForFunction(() =>
        getComputedStyle(document.querySelector('#wide')!).getPropertyValue('object-view-box').startsWith('inset('),
      )
      await sameMark()
      await expect.poll(() => writes.length).toBe(1)
      await crop(true)
      await page.click(field, { count: 3 })
      await page.keyboard.type('155')
      await page.keyboard.press('Enter')
      await page.keyboard.press('ArrowDown')
      await nextFrames(page)
      const top = await page.$eval(picture, (el) => el.getBoundingClientRect().y)
      expect(await page.$eval(slider, (el) => el.getAttribute('aria-valuetext'))).toBe('155%')
      await page.click(save)
      await close()
      await frame.waitForFunction(() =>
        getComputedStyle(document.querySelector('#tall')!).getPropertyValue('object-view-box').startsWith('inset('),
      )
      await crop(true)
      expect(await page.$eval(picture, (el) => el.getBoundingClientRect().y)).toBeCloseTo(top, 0)
      await page.keyboard.press('Escape')
      await close()
      await crop()
      await sameMark()
      expect(await position(picture)).toBeCloseTo(preview, 0)
      await page.keyboard.press('ArrowLeft')
      await page.focus('[data-crop-editor] button:first-of-type')
      await page.keyboard.press('Enter')
      await close()
      await nextFrames(page)
      expect(writes).toHaveLength(2)

      // An unchanged crop must leave the saved HTML and undo stack alone.
      await crop()
      await page.mouse.click(x, y)
      await page.click(save)
      await close()
      await nextFrames(page)
      expect(writes).toHaveLength(2)

      await crop()
      await page.keyboard.press('ArrowLeft')
      await page.evaluate(() => window.canvasPageHarness.setRole('view'))
      await close()
      expect(writes).toHaveLength(2)
    },
    45_000,
  )
})
