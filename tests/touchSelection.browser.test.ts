import { beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { frameBarrier, nextProbeAnswer } from './browser'
import { drawingPage, holdReplies, layerFrame, page, patchRequests, seedFrames, visibleDrawing } from './drawingPage'

const source = layerFrame(`
  <div id="card" style="position:absolute;left:40px;top:80px;width:210px;height:160px;background:coral;font-size:26px">
    <span id="label">Headline</span>
  </div>
`)
const iframe = 'iframe[title="Layers"]'

describe.skipIf(!findBrowserPath())('touch selection in a frame', () => {
  drawingPage()
  beforeEach(async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true })
    await page.waitForFunction(() => !!window.drawingHarness)
    await seedFrames([source])
    await page.evaluate(() => window.drawingHarness.viewport({ x: 0, y: 0, zoom: 1 }))
    await page.waitForSelector(iframe)
    await frameBarrier(page, iframe)
  })

  async function point() {
    const box = await visibleDrawing('Layers', '#label')
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
  }
  const picked = () => page.evaluate(() => window.drawingHarness.state().selectedElement?.selector ?? null)

  it('keeps the inline label selected through a second press and a slight wobble', async () => {
    const { x, y } = await point()
    await page.touchscreen.tap(x, y)
    await expect.poll(picked).toBe('#label')
    await page.waitForSelector('[data-element-outline]')
    const finger = await page.touchscreen.touchStart(x, y)
    await frameBarrier(page, iframe)
    expect(await picked()).toBe('#label')
    const probed = await nextProbeAnswer(page, iframe)
    await finger.move(x + 4, y + 3)
    await finger.end()
    await probed()
    await frameBarrier(page, iframe)
    expect(await page.$('[data-editing-outline]')).toBeNull()
    expect(await picked()).toBe('#label')
    expect(patchRequests).toBe(0)
  })

  it('still lets a mouse double-click edit text after a touch pick on a phone', async () => {
    const { x, y } = await point()
    await page.touchscreen.tap(x, y)
    await expect.poll(picked).toBe('#label')
    await page.mouse.click(x, y, { count: 2 })
    await page.waitForSelector('[data-editing-outline]')
    expect(patchRequests).toBe(0)
  })

  it('keeps the nested selection when undo replaces the document before another tap answers', async () => {
    const { x, y } = await point()
    const cardY = y + 80
    await page.touchscreen.tap(x, cardY)
    await expect.poll(picked).toBe('#card')
    await page.waitForSelector('[data-element-outline]')
    const finger = await page.touchscreen.touchStart(x, cardY)
    await finger.move(x + 30, cardY)
    await finger.end()
    await expect.poll(() => patchRequests).toBe(1)
    await expect.poll(async () => (await point()).x).toBe(x + 30)
    await page.touchscreen.tap(x + 30, y)
    await expect.poll(picked).toBe('#label')
    await page.waitForSelector('[data-element-outline]')
    await holdReplies('tondo:probe-result')
    await page.touchscreen.tap(x + 30, cardY)
    await page.waitForFunction(() => !!window.heldReplies?.events.length)
    await page.evaluate(async () => {
      await window.drawingHarness.undo()
      window.releaseReplies()
    })
    await expect.poll(async () => (await point()).x).toBe(x)
    expect(await picked()).toBe('#label')
  })

  async function becomeViewer() {
    await page.evaluate((frame) => {
      window.drawingHarness.seed({
        id: 'c',
        name: 'Draw',
        frames: [frame],
        pages: [{ id: 'first', name: 'Main' }],
        createdAt: 0,
        updatedAt: 0,
        role: 'view',
      })
    }, source)
  }

  it('cancels a touch drag when access changes before release', async () => {
    const { x, y } = await point()
    const cardY = y + 80
    await page.touchscreen.tap(x, cardY)
    await expect.poll(picked).toBe('#card')
    await page.waitForSelector('[data-element-outline]')
    const finger = await page.touchscreen.touchStart(x, cardY)
    await finger.move(x + 30, cardY)
    await expect.poll(async () => (await point()).x).toBe(x + 30)
    await becomeViewer()
    await finger.end()
    await expect.poll(async () => (await point()).x).toBe(x)
    expect(patchRequests).toBe(0)
  })

  it('ignores a tap reply after the canvas becomes read-only', async () => {
    const { x, y } = await point()
    await holdReplies('tondo:probe-result')
    await page.touchscreen.tap(x, y)
    await page.waitForFunction(() => !!window.heldReplies?.events.length)
    await becomeViewer()
    await page.evaluate(() => window.releaseReplies())
    await frameBarrier(page, iframe)
    expect(await page.evaluate(() => window.drawingHarness.state().selectedIds)).toEqual(['layers'])
    expect(await picked()).toBeNull()
  })
})
