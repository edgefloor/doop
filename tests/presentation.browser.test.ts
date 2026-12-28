import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('presentation handoff', () => {
  const pages = pagePerTest()

  it('previews and copies the same ordered frames as PDF, with a manual fallback when copying fails', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    const frames = ['Cabins', 'Alternate', 'Ticket', 'Cover'].map((name, i) => ({
      ...canvasFrame({ id: name, name, x: i * 450, y: 0, width: 390, height: 844 }),
      hidden: name === 'Alternate',
    }))
    await openCanvasPage(page, frames)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('Clipboard unavailable')) },
      })
    })
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('KeyE')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await page.locator('[role="dialog"] ::-p-text(Presentation link)').click()
    await page.locator('[aria-label="Move Cover, Page 3"]').click()
    await page.locator('[role="menuitemradio"] ::-p-text(Cabins)').click()
    await page.waitForSelector('[aria-label="Move Cover, Page 1"]')
    const preview = '[role="dialog"] a[aria-label="Preview"]'
    const link = await page.$eval(preview, (el) => (el as HTMLAnchorElement).href)
    expect(new URL(link).search).toBe('?slide=Cover&slide=Cabins&slide=Ticket')
    const copy = () => page.locator('[role="dialog"] ::-p-text(Copy link)').click()
    await copy()
    const field = await page.waitForSelector('[role="dialog"] input[readonly][data-slot="input"]')
    expect(await field!.evaluate((input) => (input as HTMLInputElement).value)).toBe(link)
    expect(await page.$eval('[role="dialog"]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        document.body.dataset.copied = value
      }
    })
    await copy()
    await page.waitForSelector('[role="dialog"] ::-p-text(Copied)')
    expect(await page.evaluate(() => document.body.dataset.copied)).toBe(link)
    await page.locator('[role="dialog"] label ::-p-text(Alternate)').click()
    expect(await page.$(preview)).toBeNull()
    expect(await page.$eval('[role="alert"]', (el) => el.textContent)).toMatch(/hidden frames/)
    await page.locator('[role="dialog"] label ::-p-text(Alternate)').click()
    await page.locator('[role="dialog"] ::-p-text(Back)').click()
    await page.locator('[role="dialog"] ::-p-text(PDF document)').click()
    const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/export.pdf'))
    await page.locator('::-p-text(Download PDF)').click()
    expect(new URL((await request).url()).searchParams.get('frames')).toBe(
      new URL(link).searchParams.getAll('slide').join(','),
    )
  }, 30_000)
})
