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
  html: `<!doctype html><html><style>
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
 <button class="checkout" data-tondo-locked><span>Continue to payment</span><span>→</span></button></main></html>`,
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
  it('copies design fills and shadows with Outlines on, then leaves the overlay intact', async () => {
    const page = await open()
    const frame = await page.waitForSelector('iframe[title="Checkout · Review"]')
    const doc = await frame!.contentFrame()
    await frame!.evaluate((el) =>
      (el as HTMLIFrameElement).contentWindow!.postMessage({ type: 'tondo:outlines', on: true }, '*'),
    )
    const fill = () => doc!.$eval('.checkout', (el) => getComputedStyle(el).backgroundColor)
    await expect.poll(fill).toBe('rgba(0, 0, 0, 0)')
    const p = await point(page, 295, 335)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector('[data-css-property="background-color"]')
    await page.click('[data-css-property="background-color"]')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('#185445')
    await page.click('[data-handoff] [aria-label="Select parent"]')
    await page.waitForSelector('[data-css-property="box-shadow"]')
    expect(await fill()).toBe('rgba(0, 0, 0, 0)')
    expect(await doc!.$eval('main', (el) => getComputedStyle(el).boxShadow)).toBe('none')
  })
  it('copies properties through Outlines and pastes the original fill and shadow in Edit', async () => {
    const page = await open(false, 'edit')
    const html = `<!doctype html><style>
      button{display:block;width:220px;height:80px;margin:32px}
      #source{background:#185445;box-shadow:0 6px 12px #123456}
    </style><button id="source">Pay</button><button id="target">Back</button>`
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('order', { html }), html)
    const frame = await page.waitForSelector('iframe[title="Checkout · Review"]')
    const doc = await frame!.contentFrame()
    await doc!.waitForSelector('#source')
    const outline = (on: boolean) =>
      frame!.evaluate(
        (el, on) => (el as HTMLIFrameElement).contentWindow!.postMessage({ type: 'tondo:outlines', on }, '*'),
        on,
      )
    const look = (selector: string) =>
      doc!.$eval(selector, (el) => {
        const cs = getComputedStyle(el)
        return [cs.backgroundColor, cs.boxShadow]
      })
    const original = await look('#source')
    await outline(true)
    const overlay = ['rgba(0, 0, 0, 0)', 'none']
    await expect.poll(() => look('#source')).toEqual(overlay)
    const p = await point(page, 120, 65)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector('[data-handoff] [title="button#source"]')
    await page.click('[role="treeitem"][aria-selected="true"]', { button: 'right' })
    await page.locator('[role="menuitem"]::-p-text(Copy properties)').click()
    await page.waitForFunction(() => !!localStorage.getItem('tondo:style-clip'))
    expect(await look('#source')).toEqual(overlay)
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await outline(false)
    await expect.poll(() => look('#source')).toEqual(original)
    await page.click('[data-row-key="order|#target"]')
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(mod)
    await page.keyboard.down('Alt')
    await page.keyboard.press('v')
    await page.keyboard.up('Alt')
    await page.keyboard.up(mod)
    await expect.poll(() => look('#target'), { timeout: 3000 }).toEqual(original)
  })

  it('hides the compact Layers sign-off when a resize fails before Inspect opens', async () => {
    const page = await open(false, 'edit')
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.click('[data-frame-title]')
    const badge = '[role="treeitem"] [aria-label="Approved"]'
    await page.waitForSelector(badge)
    await page.evaluate(() => {
      const request = window.fetch
      window.fetch = async (input, init) => {
        if (!String(input).endsWith('/frames/order') || init?.method !== 'PATCH') return request(input, init)
        document.body.dataset.width = String(JSON.parse(String(init.body)).width)
        return Response.json({ error: 'Resize rejected' }, { status: 400 })
      }
    })
    const grip = await page.waitForSelector('[data-frame-resize-handle="e"]')
    const box = await grip!.boundingBox()
    const x = box!.x + box!.width / 2
    const y = box!.y + box!.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 56, y, { steps: 4 })
    await page.mouse.up()
    await page.waitForFunction(() => document.body.textContent?.includes('Resize rejected'))
    expect(await page.evaluate(() => Number(document.body.dataset.width))).toBeGreaterThan(receipt.width)
    await page.click(inspect)
    await page.waitForSelector('[data-handoff]')
    expect(await page.$(badge)).toBeNull()
    await page.evaluate((width) => window.canvasPageHarness.patchFrame('order', { width }), receipt.width)
    await page.waitForSelector(badge)
  })

  it('keeps a late approval tied to the design before a rejected theme change', async () => {
    const page = await open(false, 'edit')
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.evaluate((approved) => {
      window.canvasPageHarness.patchFrame('order', { approval: null })
      window.canvasPageHarness.setTokens([], ['Evening'])
      const request = window.fetch
      window.fetch = async (input, init) => {
        if (String(input).endsWith('/frames/order/approval') && init?.method === 'PUT') {
          document.body.dataset.approving = 'true'
          await new Promise((resolve) => window.addEventListener('approved', resolve, { once: true }))
          return Response.json({ ...approved, updatedAt: 1 })
        }
        if (String(input).endsWith('/frames/order') && init?.method === 'PATCH')
          return Response.json({ error: 'Theme edit failed' }, { status: 400 })
        return request(input, init)
      }
    }, receipt)
    await page.click('[data-frame-title]')
    await page.locator('[role="combobox"][aria-label="Status"]').click()
    await page.locator('[role="option"]::-p-text(Approved)').click()
    await page.waitForSelector('body[data-approving]')
    await page.click('[role="tab"][title="Tokens"]')
    await page.click('[role="radio"]::-p-text(Evening)')
    await page.waitForFunction(() => document.body.textContent?.includes('Theme edit failed'))
    await page.evaluate(() => window.dispatchEvent(new Event('approved')))
    await page.waitForSelector('[data-frame-title] [aria-label="Approved"]')
    await page.click(inspect)
    const p = await point(page, 295, 335)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector(padding)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('order'))).toContain('Evening')
    expect(await page.$('[data-handoff] [aria-label="Approved"]')).toBeNull()
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('order', { html }), receipt.html)
    await page.waitForSelector('[data-handoff] [aria-label="Approved"]')
  })

  it('withholds approval for a pending and then failed design edit across returns to Inspect', async () => {
    const page = await open(false, 'edit')
    const badge = '[data-handoff] [aria-label="Approved"]'
    const p = await point(page, 295, 335)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector(badge)
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.evaluate(() => {
      window.canvasPageHarness.setTokens([], ['Evening'])
      const request = window.fetch
      window.fetch = async (input, init) => {
        if (!String(input).endsWith('/frames/order') || init?.method !== 'PATCH') return request(input, init)
        document.body.dataset.saving = 'true'
        await new Promise((resolve) => window.addEventListener('reject-edit', resolve, { once: true }))
        return Response.json({ error: 'Theme edit failed' }, { status: 400 })
      }
    })
    await page.click('[role="tab"][title="Tokens"]')
    await page.click('[role="radio"]::-p-text(Evening)')
    await page.waitForSelector('body[data-saving]')
    await page.click(inspect)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector(padding)
    expect(await page.$('[aria-label="Approved"]')).toBeNull()
    await page.evaluate(() => window.dispatchEvent(new Event('reject-edit')))
    await page.waitForFunction(() => document.body.textContent?.includes('Theme edit failed'))
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.click(inspect)
    await page.waitForSelector(padding)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('order'))).toContain('Evening')
    expect(await page.$('[aria-label="Approved"]')).toBeNull()
    await page.evaluate((html) => window.canvasPageHarness.patchFrame('order', { html }), receipt.html)
    await page.waitForSelector(badge)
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

  it('navigates pages and reads nested context menus without moving or changing the design', async () => {
    const page = await open(false, 'edit')
    const move = '[aria-label="Move selection to page"]'
    const shop = '[data-page-id="c:page1"] button'
    const drafts = '[data-page-id="drafts"] button'
    const menu = '[role="menu"]'
    const closeMenu = async () => {
      await page.keyboard.press('Escape')
      await page.waitForSelector(menu, { hidden: true })
    }
    await page.evaluate(() =>
      window.canvasPageHarness.setPages([
        { id: 'c:page1', name: 'Storefront' },
        { id: 'drafts', name: 'Explorations' },
      ]),
    )
    await page.click(drafts)
    await page.waitForSelector(drafts + '[aria-current]')
    await page.click(shop)
    await waitForFrameZoom(page, 1)
    const p = await point(page, 120, 110)
    await page.mouse.click(p.x, p.y)
    await page.waitForSelector('[data-handoff] [title="h2"]')
    expect(await page.$(move + ', [aria-label="Add page"], [aria-label="New frame"]')).toBeNull()
    await page.click(shop, { button: 'right' })
    await page.waitForSelector(menu)
    expect(await page.$eval(menu, (el) => el.textContent)).toBe('Copy link to page')
    await closeMenu()
    await page.click('[role="treeitem"][aria-selected="true"]', { button: 'right' })
    await page.waitForSelector(menu)
    const layerMenu = await page.$eval(menu, (el) => el.textContent)
    expect(layerMenu).toContain('Copy selector')
    expect(layerMenu).not.toMatch(/Paste|Cut|Duplicate|Delete|Hide|Lock/)
    await page.click('[role="menuitem"]::-p-text(Copy selector)')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/h2/i)
    await page.waitForSelector(menu, { hidden: true })
    await page.mouse.click(p.x, p.y, { button: 'right' })
    await page.waitForSelector(menu)
    const frameMenu = await page.$eval(menu, (el) => el.textContent)
    expect(frameMenu).toContain('Version history')
    expect(frameMenu).not.toMatch(/Move to page|Set status|Delete|Cut|Duplicate/)
    await closeMenu()
    await page.waitForSelector('[data-handoff] [title="h2"]')

    // A move actually submitted in Edit still finishes if Inspect opens before its reply.
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.waitForSelector(move)
    await page.evaluate((frame) => {
      const request = window.fetch
      window.fetch = async (input, init) => {
        if (!String(input).endsWith('/frames/order') || init?.method !== 'PATCH') return request(input, init)
        const { pageId } = JSON.parse(String(init.body))
        await new Promise((resolve) => window.addEventListener('finish-move', resolve, { once: true }))
        return Response.json({ ...frame, pageId, updatedAt: 1 })
      }
    }, receipt)
    await page.click(move)
    await page.locator('[role="option"]').click()
    await page.click(inspect)
    await page.evaluate(() => window.dispatchEvent(new Event('finish-move')))
    await page.waitForSelector(drafts + '[aria-current]')
    await page.waitForSelector('[data-frame-title]')
    expect(await page.$(move)).toBeNull()
    expect(await page.evaluate(() => window.canvasPageHarness.tool())).toBe('inspect')
  })

  it('keeps Find and theme previews local, including during temporary zoom and role changes', async () => {
    const page = await open(false, 'edit')
    const field = 'input[aria-label="Find"]'
    const replacement = 'input[aria-label="Replace with"]'
    const writes: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/frames/') && request.method() !== 'GET') writes.push(path)
    })
    await page.click('button[aria-label="Find"]')
    await page.type(field, 'Linen')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-handoff] [title="p"]')
    await page.click('[aria-label="Find options"]')
    await page.waitForSelector('[role="menu"]')
    expect(await page.$eval('[role="menu"]', (menu) => menu.textContent)).not.toContain('Replace')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="menu"]', { hidden: true })
    await page.keyboard.down('Control')
    await page.keyboard.down('Alt')
    await page.keyboard.press('f')
    await page.keyboard.up('Alt')
    await page.keyboard.up('Control')
    expect(await page.$(replacement)).toBeNull()
    await page.click('[aria-label="Close find"]')
    await page.evaluate(() => window.canvasPageHarness.setTokens([], ['Evening']))
    await page.click('[role="tab"][title="Tokens"]')
    await page.click('[role="radio"]::-p-text(Evening)')
    expect(await page.$('[aria-label="Add a theme"]')).toBeNull()
    await page.keyboard.down('KeyZ')
    await page.keyboard.press('Delete')
    await page.waitForSelector('[data-handoff] [title="p"]')
    const zoom = () => page.$eval('[aria-label="Zoom level"] span', (el) => parseInt(el.textContent!, 10))
    const before = await zoom()
    const p = await point(page, 145, 180)
    await page.mouse.click(p.x, p.y)
    await page.keyboard.up('KeyZ')
    await expect.poll(zoom).toBeGreaterThan(before)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('order'))).toBe(receipt.html)
    expect(writes).toEqual([])
    for (const role of ['view', 'comment', 'edit'] as const) {
      await page.evaluate((role) => window.canvasPageHarness.setRole(role), role)
      await page.waitForSelector(inspect + '[aria-checked="true"]')
      expect(!!(await page.$('[role="radio"][aria-label^="Comment mode"]'))).toBe(role !== 'view')
      expect(await page.$('[aria-label="Add a theme"]')).toBeNull()
    }
    await page.click('[role="radio"][aria-label="Edit mode"]')
    await page.waitForSelector('[aria-label="Add a theme"]')
    await page.click('[role="radio"]::-p-text(Evening)')
    await expect.poll(() => writes).toEqual(['/api/frames/order'])
  })
})
