import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const modal = '[data-slot="modal"][data-state="open"]'
const frame = {
  ...canvasFrame({ id: 'poster', name: 'Festival', x: 0, y: 0, width: 540, height: 720 }),
  html: '<h1>July</h1>',
}
const prior = { ...frame, width: 1440, height: 900, html: '<h1>June</h1>' }

async function history(page: Page, mode: 'edit' | 'comment' | 'inspect' = 'edit') {
  await page.setViewport({ width: 950, height: 900, hasTouch: true })
  await openCanvasPage(page, [frame], '', { role: mode === 'comment' ? 'comment' : 'edit' })
  if (mode === 'inspect') await page.keyboard.press('KeyI')
  await page.evaluate(
    (prior, frame) => {
      const original = window.fetch
      let fail = true
      window.fetch = async (input, init) => {
        const url = String(input)
        const version = {
          id: 'earlier',
          frameId: 'poster',
          width: prior.width,
          height: prior.height,
          savedBy: 'Mira',
          savedAt: Date.now() - 3_600_000,
        }
        if (url.endsWith('/poster/versions')) return Response.json([version])
        if (url.endsWith('/poster/versions/earlier')) {
          if (fail) {
            fail = false
            return Response.json({}, { status: 503 })
          }
          return Response.json({ ...version, html: prior.html })
        }
        if (url.endsWith('/poster/versions/earlier/restore'))
          return Response.json({ frame: { ...prior, updatedAt: 1 }, replaced: frame })
        return original(input, init)
      }
    },
    prior,
    frame,
  )
  await page.click('[data-frame-title]', { button: 'right' })
  await page.waitForSelector('[role="menuitem"]::-p-text(Version history)')
  await page.click('[role="menuitem"]::-p-text(Version history)')
  await page.waitForSelector(modal + ' [role="option"] + [role="option"]')
  await page.focus(modal + ' [role="option"]')
  await page.keyboard.press('ArrowDown')
  await page.waitForSelector(modal + ' button::-p-text(Try again)')
  expect(await page.$(modal + ' iframe')).toBeNull()
  await page.click(modal + ' button::-p-text(Try again)')
  await page.waitForSelector(modal + ' iframe[title="v1"]')
}

describe.skipIf(!findBrowserPath())('frame version history', () => {
  const pages = pagePerTest()
  it('recovers a failed preview, compares both sizes, then attaches the revision without replacing the design', async () => {
    const page = await pages.open()
    await history(page)
    await page.click(modal + ' button::-p-text(Compare)')
    await page.waitForSelector(modal + ' iframe[title="Current"]')
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    await page.waitForFunction(
      (selector) => {
        const dialog = document.querySelector(selector)!
        const frames = [...dialog.querySelectorAll('iframe')]
        return (
          frames.length === 2 &&
          dialog.scrollWidth === dialog.clientWidth &&
          frames.every((el) => {
            const rect = el.getBoundingClientRect()
            const box = el.parentElement!.parentElement!.getBoundingClientRect()
            return (
              rect.width > 40 &&
              rect.left >= box.left - 1 &&
              rect.right <= box.right + 1 &&
              rect.top >= box.top - 1 &&
              rect.bottom <= box.bottom + 1 &&
              el.getAttribute('sandbox') === ''
            )
          })
        )
      },
      {},
      modal,
    )
    await page.tap(modal + ' button::-p-text(Use as reference)')
    const chip = await page.waitForSelector('[title="Reference · v1 · Festival"]')
    expect(await chip!.$eval('span.truncate', (el) => el.textContent)).toBe('v1 · Festival')
    expect(await chip!.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth)).toBe(true)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('poster'))).toBe(frame.html)
  })

  it.each(['inspect', 'comment'] as const)(
    'compares without restoring or opening an agent task in %s',
    async (mode) => {
      const page = await pages.open()
      await history(page, mode)
      const actions = await page.$eval(modal, (el) => el.textContent)
      expect(actions).toContain('Compare')
      expect(actions).not.toContain('Restore')
      expect(actions).not.toContain('Use as reference')
    },
  )

  it('keeps the original when a restore is cancelled or another writer has changed it', async () => {
    const page = await pages.open()
    await history(page)
    const confirm = '[role="alertdialog"][data-state="open"]'
    const ask = async () => {
      await page.click(modal + ' button::-p-text(Restore…)')
      await page.waitForSelector(confirm + ' button:focus')
      await page.$eval(confirm, async (el) => {
        await Promise.all(el.getAnimations().map((animation) => animation.finished))
      })
    }
    await ask()
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="alertdialog"]', { hidden: true })
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('poster'))).toBe(frame.html)
    await ask()
    await page.evaluate(() => window.canvasPageHarness.patchFrame('poster', { html: 'newer', updatedAt: 1 }))
    await page.click(confirm + ' button::-p-text(Restore this version)')
    await page.waitForSelector(modal + ' [role="alert"]')
    await page.waitForSelector(modal + ' iframe[title="Current"]')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('poster'))).toBe('newer')
    await page.waitForSelector('[role="alertdialog"]', { hidden: true })
    await ask()
    await page.click(confirm + ' button::-p-text(Restore this version)')
    await page.waitForSelector(modal, { hidden: true })
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('poster'))).toBe(prior.html)
  })
})
