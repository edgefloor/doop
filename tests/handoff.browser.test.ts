import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { reopenedRecord } from '../shared/frameStatuses'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const receipt = {
  ...canvasFrame({ id: 'order', name: 'Checkout · Review', x: 0, y: 0, width: 540, height: 440 }),
  approval: {
    status: 'ready_for_dev' as const,
    approvedBy: 'Jo',
    approvedByUserId: 'tester',
    approvedAt: 12345,
    approvedFrameUpdatedAt: 0,
  },
  html: `<!doctype html><style>
 body{margin:0;background:#f4f3ef;font:16px/1.5 Arial;color:#18342e}
 main{margin:32px;background:white;padding:32px;border-radius:22px;box-shadow:0 6px 24px #132f210c}
 header,footer,p{display:flex;justify-content:space-between;align-items:center;margin:0}
 small{color:#496d60;font:600 11px/16px Arial;letter-spacing:1.75px}
 h2{font:normal 36px/48px Georgia;margin:12px 0 24px}
 p{margin:8px 0} hr{border:0;border-top:1px solid #ddd;margin:18px 0}
 footer{margin-bottom:26px;font:bold 20px/28px Arial}
 button{display:flex;justify-content:space-between;align-items:center;gap:12.5px;width:100%;border:0;color:white;background:#185445;padding:14px 22px 14px 20px;border-radius:8px 18px;font:600 16px/22px Arial}
 </style><main><header><small>FERN &amp; FIELD</small><small>02 / 03</small></header>
 <h2>Review your order</h2><p>Linen throw <span>$84.00</span></p><p>Delivery <span>$6.00</span></p>
 <hr><footer>Total <span>$90.00</span></footer>
 <button class="checkout" data-tondo-locked><span>Continue to payment</span><span>→</span></button></main>`,
}

async function point(page: Page, x: number, y: number) {
  return page.$eval(
    '[data-frame-surface]',
    (el, x, y) => {
      const r = el.getBoundingClientRect()
      const zoom = r.width / (el as HTMLElement).offsetWidth
      return { x: r.left + x * zoom, y: r.top + y * zoom }
    },
    x,
    y,
  )
}

describe.skipIf(!findBrowserPath())('Inspect', () => {
  const pages = pagePerTest({ permissions: ['clipboard-read', 'clipboard-sanitized-write'] })
  const inspect = '[role="radio"][aria-label="Inspect"]'
  const padding = '[data-css-property="padding"]'
  const group = '[aria-label="Copy CSS · Spacing"]'
  async function open(mobile = false, role: 'view' | 'comment' | 'edit' = 'view') {
    const page = await pages.open()
    page.setDefaultTimeout(5000)
    await page.setViewport(
      mobile ? { width: 375, height: 812, hasTouch: true, isMobile: true } : { width: 1440, height: 940 },
    )
    if (process.platform === 'darwin')
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            readText: async () => document.body.dataset.clip,
            writeText: async (value: string) => {
              document.body.dataset.clip = value
            },
          },
        })
      })
    await openCanvasPage(page, [receipt], '', { role })
    if (mobile) await page.tap(inspect)
    else await page.click(inspect)
    await page.waitForSelector(inspect + '[aria-checked="true"]')
    await waitForFrameZoom(page, 1)
    return page
  }
  it('inspects a locked button and reuses the measured spacing', async () => {
    const page = await open()
    const p = await point(page, 295, 335)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector(padding)
    expect(
      await page.$eval('[data-bounds]', (box) => {
        const values = [...box.querySelectorAll('button')]
        return values.map((value) => {
          const range = document.createRange()
          range.selectNodeContents(value)
          return range.getClientRects().length === 1 ? value.textContent : 'wrapped'
        })
      }),
    ).toEqual(['311', '64', '412', '50', '64', '79'])
    await page.click('[data-bounds] [aria-label*="Width"]')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('412px')
    await page.click('[data-css-property="background-color"]')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('#185445')
    await page.click(padding)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('14px 22px 14px 20px')
    await page.click(group)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('gap: 12.5px;')
    expect(
      await page.evaluate(async () => {
        const target = document.createElement('div')
        target.style.cssText = await navigator.clipboard.readText()
        document.body.append(target)
        const cs = getComputedStyle(target)
        return [cs.paddingLeft, cs.paddingRight, cs.gap]
      }),
    ).toEqual(['20px', '22px', '12.5px'])
    await page.evaluate(
      (html, approval) =>
        window.canvasPageHarness.patchFrame('order', { html: html.replace('12.5px', '7.25px'), approval }),
      receipt.html,
      reopenedRecord(receipt.approval),
    )
    await page.waitForFunction(() =>
      document.querySelector('[data-css-property="gap"]')?.textContent?.includes('7.25px'),
    )
    await page.waitForSelector('[data-handoff] [aria-label="Changed since approval"]')
    await page.click('[data-handoff] [aria-label="Select parent"]')
    await page.waitForFunction(() => document.querySelector('[data-handoff]')?.textContent?.includes('main'))
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector('[data-css-property="gap"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-handoff]', { hidden: true })
  })
  it('touch inspection opens details without losing the selection', async () => {
    const page = await open(true, 'comment')
    // A tap on the visible text picks the nested span first.
    const p = await point(page, 125, 335)
    await page.touchscreen.tap(p.x, p.y)
    await page.waitForFunction(() => document.querySelector('[data-handoff]')?.textContent?.includes('span'))
    await page.tap('[data-handoff] [aria-label="Select parent"]')
    await page.waitForFunction(() => document.querySelector('[data-handoff]')?.textContent?.includes('button.checkout'))
    await page.tap('[data-handoff] button[aria-expanded]')
    await page.waitForSelector(padding)
    await page.tap(group)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('gap: 12.5px')
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw new Error('Denied')
      }
    })
    await page.tap(padding)
    const manual = await page.waitForSelector('[data-handoff] textarea[readonly]')
    expect(await manual!.evaluate((el) => (el as HTMLTextAreaElement).value)).toBe('14px 22px 14px 20px')
    await page.tap('[data-handoff] button[aria-expanded]')
    await page.waitForSelector(padding, { hidden: true })
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('order'))).toBe(receipt.html)
  })
  it('measures into a locked frame as a guest and can return after closing Inspect', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 840, height: 760 })
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('tondo:panel-layout', 'docked')
      document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('dark'))
    })
    await openCanvasPage(page, [{ ...receipt, locked: true }], '?fixtureGuest', { role: 'view' })
    await page.keyboard.press('KeyI')
    await page.waitForSelector('[data-handoff]')
    await waitForFrameZoom(page, 1)
    const p = await point(page, 295, 335)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector(padding)
    await page.waitForSelector('[data-guest-auth="signin"]', { hidden: true })
    const over = await point(page, 295, 270)
    await page.mouse.move(over.x, over.y)
    await page.keyboard.down('Alt')
    await page.waitForFunction(() => document.querySelector('[data-measure-distance="y"]')?.textContent === '26')
    await page.keyboard.up('Alt')
    await page.click('[data-handoff] [aria-label="Close"]')
    await page.waitForSelector('[data-handoff]', { hidden: true })
    await page.waitForSelector('[data-guest-auth="signin"]', { visible: true })
    await page.keyboard.press('KeyI')
    await page.waitForSelector(padding)
    expect(await page.$('[data-resize-handle]')).toBeNull()
  })
  it('keeps edits out of inspection on an editable canvas', async () => {
    const page = await open(false, 'edit')
    const writes: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/frames/') && request.method() !== 'GET') writes.push(path)
    })
    const p = await point(page, 120, 110)
    await page.mouse.click(p.x, p.y, { count: 2 })
    await page.waitForSelector('[data-css-property="font-family"]')
    // Copy link must fall back to the frame instead of stamping a new ID.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(mod)
    await page.keyboard.press('KeyL')
    await page.keyboard.up(mod)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\?frame=order$/)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Delete')
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x + 80, p.y + 30, { steps: 5 })
    await page.mouse.up()
    expect(await page.$('[data-editing-outline], [data-resize-handle]')).toBeNull()
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('order'))).toBe(receipt.html)
    expect(await page.evaluate(() => window.canvasPageHarness.tool())).toBe('inspect')
    await page.evaluate(() => window.canvasPageHarness.setRole('view'))
    await page.waitForSelector('[data-css-property="font-family"]')
    expect(await page.evaluate(() => window.canvasPageHarness.tool())).toBe('inspect')
    expect(writes).toEqual([])
  })
})
