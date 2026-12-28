import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('reviewing a previous design', () => {
  const pages = pagePerTest()

  it('switches between a saved and live design without restoring, even after a resize', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await page.evaluateOnNewDocument(() => {
      const fetch = window.fetch
      const version = { id: 'old', width: 390, height: 620, savedBy: 'Mira', savedAt: 1, htmlBytes: 32 }
      window.fetch = (input, init) => {
        if (String(input).endsWith('/frames/trip/versions')) return Promise.resolve(Response.json([version]))
        if (String(input).endsWith('/frames/trip/versions/old'))
          return Promise.resolve(Response.json({ ...version, html: '<body>Choose dates</body>' }))
        return fetch(input, init)
      }
    })
    await openCanvasPage(page, [
      {
        ...canvasFrame({ id: 'trip', name: 'Trip', x: 0, y: 0, width: 390, height: 620 }),
        html: '<body>Check availability</body>',
      },
    ])
    await page.click('[data-frame-title]')
    await page.locator('button::-p-text(History)').click()
    await page.locator('[role=dialog] button::-p-text(v1)').click()
    const preview = '[role=dialog] iframe'
    const compare = '[aria-label="Compare versions"]'
    await page.waitForSelector(preview)
    expect(await page.$eval(preview, (el) => el.getAttribute('srcdoc'))).toContain('Choose dates')
    expect(await page.$eval(preview, (el) => el.getAttribute('sandbox'))).toBe('')
    await page.click(compare + ' button:last-child')
    expect(await page.$eval(preview, (el) => el.getAttribute('srcdoc'))).toContain('Check availability')
    expect(await page.$eval('[role=dialog]', (el) => el.textContent)).not.toContain('Restore this version')
    await page.setViewport({ width: 375, height: 667 })
    await page.waitForFunction(() => {
      const frame = document.querySelector('[role=dialog] iframe')?.getBoundingClientRect()
      return frame && frame.width > 0 && frame.left > 0 && frame.right < 375 && frame.height <= 368
    })
    await page.click(compare + ' button:first-child')
    expect(await page.$eval(preview, (el) => el.getAttribute('srcdoc'))).toContain('Choose dates')
    expect(await page.$eval('[role=dialog]', (el) => el.textContent)).toContain('Restore this version')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role=dialog] iframe', { hidden: true })
    await page.waitForSelector('[role=dialog] [aria-label="Status"]')
    expect(await page.$$('[role=dialog]')).toHaveLength(1)
  })
})
