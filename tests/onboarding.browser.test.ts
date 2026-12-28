import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, nextFrames, pagePerTest, screenshotPath } from './browser'
import { canvasFrame, prepareCanvasPage } from './canvasPageFixture'

const welcome = {
  ...canvasFrame({ id: 'welcome', name: 'Welcome to Tondo', x: 120, y: 120, width: 760, height: 560 }),
  demo: true,
}

describe.skipIf(!findBrowserPath())('first canvas', () => {
  const pages = pagePerTest()

  // Unlike a saved frame, the welcome arrives after the room opens empty.
  async function enter(width: number) {
    const page = await pages.open()
    const phone = width === 390
    await page.setViewport({ width, height: 844, isMobile: phone, hasTouch: phone })
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.waitForSelector('.stage')
    await page.evaluate(() => window.canvasPageHarness.seed([]))
    await nextFrames(page)
    return page
  }

  it.each([1440, 390])('keeps setup folded and fits the incoming design at %ipx', async (width) => {
    const page = await enter(width)
    const trigger =
      width === 390
        ? 'button[aria-label="Getting started"]'
        : 'aside[aria-label="Getting started"] button[aria-expanded]'
    await page.waitForSelector(trigger)
    expect(await page.$eval(trigger, (button) => button.getAttribute('aria-expanded'))).toBe('false')
    await page.evaluate((frame) => window.canvasPageHarness.seed([frame]), welcome)
    await page.waitForSelector('iframe[title="Welcome to Tondo"]')
    await nextFrames(page)
    const visible = await page.$eval('iframe', (frame) => {
      const box = frame.getBoundingClientRect()
      const left = document
        .querySelector('[aria-label="Canvas tools"][aria-orientation="vertical"]')
        ?.getBoundingClientRect()
      const right = document
        .querySelector('[data-slot="panel"]:has([aria-label="Resize Agents panel"])')
        ?.getBoundingClientRect()
      return (
        box.left >= (left?.right ?? 0) &&
        box.right <= (right?.left ?? innerWidth) &&
        box.top > 100 &&
        box.bottom < innerHeight - 60
      )
    })
    expect(visible).toBe(true)
    await page.screenshot({ path: screenshotPath(`tondo-welcome-${width}.png`) })
    await page.click(trigger)
    await page.waitForSelector('::-p-text(Connect your own agent)')
  })

  it.each(['pan', 'draw'])('leaves the view alone when you %s', async (action) => {
    const page = await enter(1440)
    if (action === 'pan') await page.evaluate(() => window.canvasPageHarness.pan(50))
    await nextFrames(page)
    const camera = () => page.$eval('.world', (node) => (node as HTMLElement).style.transform)
    const initial = await camera()
    await page.evaluate((frame) => window.canvasPageHarness.seed([frame]), { ...welcome, demo: action === 'pan' })
    await page.waitForSelector('iframe')
    await nextFrames(page)
    expect(await camera()).toBe(initial)
  })
})
