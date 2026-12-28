import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('frame sign-off in the Inspector', () => {
  const pages = pagePerTest()

  it('keeps focus in the review flow when dismissing Status or version history', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await page.evaluateOnNewDocument(() => {
      const fetch = window.fetch
      window.fetch = (input, init) =>
        String(input).endsWith('/frames/checkout/versions') ? Promise.resolve(Response.json([])) : fetch(input, init)
    })
    await openCanvasPage(page, [
      {
        ...canvasFrame({ id: 'checkout', name: 'Checkout', x: 0, y: 0, width: 640, height: 480 }),
        approval: {
          status: 'needs_review',
          category: 'review',
          reopened: true,
          approvedBy: 'Maya',
          approvedByUserId: 'maya',
          approvedAt: 1,
          approvedFrameUpdatedAt: 0,
        },
      },
    ])
    await waitForFrameZoom(page, 1)
    await page.click('[data-frame-title]')
    const trigger = '[role="combobox"][aria-label="Status"]'
    await page.waitForSelector(trigger)
    await page.focus(trigger)
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector('[role="option"]:focus')
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(() => document.activeElement?.textContent === 'Approved')
    await page.evaluate(() => window.canvasPageHarness.patchFrame('checkout', { updatedAt: 2, html: '<p>Total</p>' }))
    await page.waitForSelector('[role="option"][aria-disabled="true"]:focus')
    await page.keyboard.press('Enter')
    expect(await page.$('[role="listbox"]')).not.toBeNull()
    await page.keyboard.press('Escape')
    await page.waitForSelector(`${trigger}:focus`)
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('View version history')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="dialog"] button:focus')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement?.textContent === 'View version history')
    expect(await page.$eval(trigger, (el) => el.textContent)).toBe('Ready for review')
  })
})
