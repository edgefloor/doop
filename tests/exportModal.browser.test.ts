import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('PDF pages in Export', () => {
  const pages = pagePerTest()
  const positions = '[role="dialog"] [data-slot="menu-button"]'

  async function checklist(page: Page) {
    const frames = ['Map', 'Draft', 'Notes', 'Cover'].map((name, i) => ({
      ...canvasFrame({ id: name, name, x: i * 400, y: 0, width: 300, height: 500 }),
      hidden: name === 'Draft',
    }))
    await openCanvasPage(page, frames)
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('KeyE')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await page.locator('[role="dialog"] ::-p-text(PDF document)').click()
    await page.waitForSelector(positions)
  }

  function order(page: Page) {
    return page.$$eval(positions, (buttons) => buttons.map((b) => b.getAttribute('aria-label')))
  }

  it('moves a cover using the keyboard, returns focus to its new position and downloads just the listed pages', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 720, height: 360 })
    await checklist(page)
    expect(await order(page)).toEqual(['Move Map, Page 1', 'Move Notes, Page 2', 'Move Cover, Page 3'])
    await page.focus('[aria-label="Move Cover, Page 3"]')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="menuitemradio"]:focus')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[aria-label="Move Cover, Page 1"]:focus')
    expect(await order(page)).toEqual(['Move Cover, Page 1', 'Move Map, Page 2', 'Move Notes, Page 3'])
    const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/export.pdf'))
    await page.locator('::-p-text(Download PDF)').click()
    expect(new URL((await request).url()).searchParams.get('frames')).toBe('Cover,Map,Notes')
  })

  it('refreshes a withdrawn page by touch without losing the order or adding the hidden frame', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await checklist(page)
    await page.tap('[aria-label="Move Cover, Page 3"]')
    await page.waitForSelector('[role="menuitemradio"]')
    await page.locator('[role="menuitemradio"] ::-p-text(Map)').click()
    await page.waitForSelector('[aria-label="Move Cover, Page 1"]')
    await page.evaluate(() => window.canvasPageHarness.patchFrame('Map', { updatedAt: 12, hidden: true }))
    await page.waitForSelector('[role="dialog"] [role="alert"]')
    expect(await page.$('[role="dialog"] ::-p-text(Download PDF)')).toBeNull()
    await page.locator('[role="dialog"] ::-p-text(Refresh pages)').click()
    await page.waitForSelector('[aria-label="Move Notes, Page 2"]')
    expect(await order(page)).toEqual(['Move Cover, Page 1', 'Move Notes, Page 2'])
    const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/export.pdf'))
    await page.locator('::-p-text(Download PDF)').click()
    expect(new URL((await request).url()).searchParams.get('frames')).toBe('Cover,Notes')
  })

  it('moves a page by touch and resets the order without restoring unchecked frames', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await checklist(page)
    await page.tap('[aria-label="Move Map, Page 1"]')
    await page.waitForSelector('[role="menuitemradio"]')
    await page.locator('[role="menuitemradio"] ::-p-text(Cover)').click()
    await page.waitForSelector('[aria-label="Move Map, Page 3"]')
    expect(await order(page)).toEqual(['Move Notes, Page 1', 'Move Cover, Page 2', 'Move Map, Page 3'])
    await page.locator('[role="dialog"] label ::-p-text(Notes)').click()
    await page.locator('::-p-text(Reset order)').click()
    expect(await order(page)).toEqual(['Move Map, Page 1', 'Move Cover, Page 2'])
    const fits = await page.$eval('[role="dialog"]', (dialog) => dialog.scrollWidth === dialog.clientWidth)
    expect(fits).toBe(true)
  })
})
