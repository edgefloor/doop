import { readFileSync } from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const source = readFileSync(import.meta.dirname + '/fixtures/pdf/report.pdf')
const preview = 'iframe[title="On canvas"]'
const modal = '[data-slot="modal"][data-state="open"]'
const existing = canvasFrame({ id: 'old', name: 'Existing', x: 0, y: 0, width: 500, height: 300 })

describe.skipIf(!findBrowserPath())('PDF review on the canvas', { timeout: 30000 }, () => {
  const pages = pagePerTest()
  it('reviews a drop locally, compares the actual editable result, and cancels without a write', async () => {
    const page = await pages.open()
    const writes: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/(frames|assets|upload)$/.test(new URL(req.url()).pathname))
        writes.push(req.url())
    })
    await openCanvasPage(page, [existing])
    await page.evaluate((data) => {
      const transfer = new DataTransfer()
      transfer.items.add(
        new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'report.pdf', { type: 'application/pdf' }),
      )
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, cancelable: true }))
    }, source.toString('base64'))
    const iframe = (await page.waitForSelector(preview))!
    const markup = await iframe.evaluate((el) => ({
      html: el.getAttribute('srcdoc'),
      sandbox: el.getAttribute('sandbox'),
    }))
    expect(markup.sandbox).toBe('')
    expect(markup.html).toContain("default-src 'none'")
    expect(markup.html).toContain('Quarterly report')
    expect(markup.html).toContain('data-tondo-drawing="path"')
    expect(markup.html).toContain('data:image/')
    expect(markup.html).not.toContain('Inter Fallback')
    await page.click(modal + ' [data-slot="segmented-item"]')
    await page.waitForSelector(modal + ' iframe + div img[alt="Original"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    expect(writes).toEqual([])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('old'))).toBe(existing.html)
  })

  it('recovers from a bad file and lets a phone user choose a page beyond the batch limit', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [existing], '?import=pdf', { pages: [{ id: 'p', name: 'Main' }] })
    const choose = async (data: Uint8Array) => {
      await page.$eval(
        modal + ' input[type=file]',
        (input, data) => {
          const transfer = new DataTransfer()
          transfer.items.add(
            new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'deck.pdf', { type: 'application/pdf' }),
          )
          ;(input as HTMLInputElement).files = transfer.files
          input.dispatchEvent(new Event('change', { bubbles: true }))
        },
        Buffer.from(data).toString('base64'),
      )
    }
    await page.waitForSelector(modal + ' input[type=file]')
    await choose(new Uint8Array([0]))
    await page.waitForSelector(modal + ' [role="alert"]')
    const pdf = await PDFDocument.create()
    for (let i = 1; i <= 51; i++) pdf.addPage([200, 100]).drawText('Side ' + i, { x: 10, y: 30 })
    await choose(await pdf.save())
    await page.waitForSelector(preview)
    await page.tap(modal + ' button[aria-label="Next page"]')
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute('srcdoc')?.includes('Side 51'),
      {},
      preview,
    )
    await page.tap(modal + ' input[aria-label="Page 51"] + span')
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.textContent?.includes('Add 2 pages'),
      {},
      modal,
    )
    expect(await page.$eval(modal, (el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
  })
})
