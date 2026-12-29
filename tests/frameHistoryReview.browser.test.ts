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
    const compare = '[data-slot="modal"] button[aria-label="Compare"]'
    const live = '[data-slot="modal"] iframe[title="Current"]'
    await page.waitForSelector(preview)
    expect(await page.$eval(preview, (el) => el.getAttribute('srcdoc'))).toContain('Choose dates')
    expect(await page.$eval(preview, (el) => el.getAttribute('sandbox'))).toBe('')
    await page.click(compare)
    await page.waitForSelector(live)
    expect(await page.$eval(live, (el) => el.getAttribute('srcdoc'))).toContain('Check availability')
    expect(await page.$$(preview)).toHaveLength(2)
    expect(await page.$eval('[role=dialog]', (el) => el.textContent)).not.toContain('Restore this version')
    await page.setViewport({ width: 375, height: 667 })
    await page.waitForFunction(() => {
      const frame = document.querySelector('[role=dialog] iframe')?.getBoundingClientRect()
      return frame && frame.width > 0 && frame.left > 0 && frame.right < 375 && frame.height <= 368
    })
    await page.click(compare)
    await page.waitForSelector(live, { hidden: true })
    expect(await page.$eval(preview, (el) => el.getAttribute('srcdoc'))).toContain('Choose dates')
    expect(await page.$eval('[role=dialog]', (el) => el.textContent)).toContain('Restore…')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('trip'))).toContain('Check availability')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role=dialog] iframe', { hidden: true })
    await page.waitForSelector('[role=dialog] [aria-label="Status"]')
    expect(await page.$$('[role=dialog]')).toHaveLength(1)
  })

  it('follows a detail through a touch resize, two versions and a return to the canvas', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 940, hasTouch: true })
    const frame = {
      ...canvasFrame({ id: 'trip', name: 'Retreat', x: 0, y: 0, width: 1000, height: 820 }),
      html: '<footer style="position:absolute;bottom:40px;right:60px">Join the waitlist</footer>',
    }
    await openCanvasPage(page, [frame])
    await page.evaluate((frame) => {
      const fetch = window.fetch
      const versions = ['Reserve a place', 'Reserve a spot', 'Join the waitlist'].map((text, index) => ({
        id: 'revision' + index,
        savedAt: 100 - index,
        savedBy: 'Mira',
        width: frame.width,
        height: frame.height,
        html: frame.html.replace('Join the waitlist', text),
      }))
      window.fetch = async (input, init) => {
        const path = String(input)
        if (path.endsWith('/trip/versions')) return Response.json(versions.map(({ html: _html, ...v }) => v))
        const version = versions.find((v) => path.endsWith('/trip/versions/' + v.id))
        return version ? Response.json(version) : fetch(input, init)
      }
    }, frame)
    await page.click('[data-frame-title]', { button: 'right' })
    await page.locator('[role="menuitem"]::-p-text(Version history)').click()
    const modal = '[data-slot="modal"][data-state="open"]'
    await page.locator(modal + ' [role=option]::-p-text(v3)').click()
    await page.waitForSelector(modal + ' iframe[title=v3]')
    await page.setViewport({ width: 375, height: 667, hasTouch: true })
    await page.waitForFunction(
      () => window.innerWidth === 375 && document.querySelectorAll('[role=dialog]').length === 1,
    )
    await page.tap(modal + ' [aria-label="Changes"]')
    await page.waitForFunction(() => {
      const [a, b] = [...document.querySelectorAll('[data-slot=modal] iframe')].map((el) => el.getBoundingClientRect())
      return a && b && a.width > 250 && a.width < 375 && a.left === b.left && a.top === b.top
    })
    const area = (await (await page.$(modal + ' iframe[title=v3]'))!.boundingBox())!
    await page.touchscreen.tap(area.x + area.width * 0.9, area.y + area.height * 0.95)
    await page.waitForSelector(modal + ' [aria-label="Compare"][aria-pressed=true]')
    const aligned = () =>
      page.$$eval('[data-slot=modal] iframe', (frames) =>
        frames.map((el) => {
          const box = el.getBoundingClientRect()
          const pane = el.closest('section')!.getBoundingClientRect()
          // The same bottom-right detail stays inside both panes.
          return (
            box.width === 1000 &&
            box.right <= pane.right &&
            box.bottom <= pane.bottom &&
            box.right > pane.right - 20 &&
            box.bottom > pane.bottom - 20
          )
        }),
      )
    await expect.poll(aligned).toEqual([true, true])
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector(modal + ' iframe[title=v2]')
    expect(await page.$eval(modal + ' iframe[title=v2]', (el) => el.getAttribute('srcdoc'))).toContain('Reserve a spot')
    await expect.poll(aligned).toEqual([true, true])
    await page.keyboard.press('End')
    await page.waitForSelector(modal + ' [role=status]::-p-text(Same design)')
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('trip'))).toBe(frame.html)
  })
})
