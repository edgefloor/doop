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
    await page.locator('[aria-label="Move Cover, Slide 3"]').click()
    await page.locator('[role="menuitemradio"] ::-p-text(Cabins)').click()
    await page.waitForSelector('[aria-label="Move Cover, Slide 1"]')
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
    const start = '[role="dialog"] [data-slot="menu-button"][aria-labelledby]'
    await page.tap(start)
    await page.waitForSelector('[role="menuitemradio"]')
    expect(await page.$$eval('[role="menuitemradio"]', (rows) => rows.map((row) => row.textContent))).toEqual([
      '1Cover',
      '2Cabins',
      '3Ticket',
    ])
    await page.locator('[role="menuitemradio"] ::-p-text(Cabins)').click()
    await page.waitForSelector('[role="dialog"] ::-p-text(Copy link)')
    const resume = link + '&frame=Cabins'
    expect(await page.$eval(preview, (el) => (el as HTMLAnchorElement).href)).toBe(resume)
    await copy()
    await page.waitForSelector('[role="dialog"] ::-p-text(Copied)')
    expect(await page.evaluate(() => document.body.dataset.copied)).toBe(resume)
    await page.locator('[role="dialog"] label ::-p-text(Alternate)').click()
    expect(await page.$(preview)).toBeNull()
    expect(await page.$eval('[role="alert"]', (el) => el.textContent)).toMatch(/hidden frames/)
    await page.locator('[role="dialog"] label ::-p-text(Alternate)').click()
    expect(await page.$eval(preview, (el) => (el as HTMLAnchorElement).href)).toBe(resume)
    await page.locator('[role="dialog"] ::-p-text(Back)').click()
    await page.locator('[role="dialog"] ::-p-text(PDF document)').click()
    const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/export.pdf'))
    await page.locator('::-p-text(Download PDF)').click()
    expect(new URL((await request).url()).searchParams.get('frames')).toBe(
      new URL(link).searchParams.getAll('slide').join(','),
    )
  }, 30_000)

  it('finds the opening in a long list and follows its frame through moves and review', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1280, height: 720 })
    const frames = Array.from({ length: 40 }, (_, i) =>
      canvasFrame({ id: String(i + 1), name: 'Route ' + (i + 1), x: i * 450, y: 0, width: 390, height: 844 }),
    )
    await openCanvasPage(page, frames)
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('KeyE')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await page.locator('[role="dialog"] ::-p-text(Presentation link)').click()
    const start = '[role="dialog"] [data-slot="menu-button"][aria-labelledby]'
    const preview = '[role="dialog"] a[aria-label="Preview"]'
    const opening = () => page.$eval(preview, (el) => new URL((el as HTMLAnchorElement).href).searchParams.get('frame'))
    await page.focus(start)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="menuitemradio"][aria-checked="true"]:focus')
    await page.keyboard.press('End')
    await page.waitForSelector('[role="menuitemradio"]:focus ::-p-text(Route 40)')
    await page.keyboard.press('Enter')
    await page.waitForSelector(start + ':focus')
    expect(await opening()).toBe('40')
    await page.keyboard.press('Enter')
    const current = await page.waitForSelector('[role="menuitemradio"][aria-checked="true"]:focus')
    expect(await current!.isIntersectingViewport({ threshold: 0.9 })).toBe(true)
    await page.keyboard.press('Escape')
    await page.locator('[aria-label="Move Route 40, Slide 40"]').click()
    await page.locator('[role="menuitemradio"] ::-p-text(Route 39)').click()
    await page.waitForSelector('[aria-label="Move Route 40, Slide 39"]')
    expect(await opening()).toBe('40')
    await page.evaluate(() => window.canvasPageHarness.patchFrame('40', { updatedAt: 12, name: 'Night train' }))
    await page.locator('::-p-text(Refresh slides)').click()
    await page.waitForSelector(start + ' ::-p-text(Night train)')
    expect(await opening()).toBe('40')
    await page.locator('[role="dialog"] label ::-p-text(Night train)').click()
    await page.locator('[role="dialog"] label ::-p-text(Night train)').click()
    expect(await opening()).toBeNull()
  }, 30_000)
})
