import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import type { Canvas, Frame } from '../shared/types'
import { fixtureUrl, pagePerTest } from './browser'

type Fixture = {
  fixtureReady: boolean
  messages: { type?: string; on?: boolean }[]
  seed: (canvas: Canvas) => void
  mountStage: (prototypeMode: boolean) => void
  play: (id: string) => void
  playSynced: (id: string, slides?: Frame[]) => void
  playerClosed: boolean
}

function frame(id: string, name: string, x: number, body: string): Frame {
  return {
    id,
    name,
    canvasId: 'c',
    pageId: 'p',
    width: 300,
    height: 240,
    x,
    y: 0,
    html: `<!doctype html><body>${body}</body>`,
    createdAt: 0,
    updatedAt: 1,
    updatedBy: 'Test',
  }
}

const canvas: Canvas = {
  id: 'c',
  name: 'Checkout',
  pages: [{ id: 'p', name: 'Flow' }],
  frames: [
    frame(
      'cart',
      'Cart · Empty',
      0,
      '<button data-tondo-on="click" data-tondo-action="navigate:filled" data-tondo-transition="push-left">Add</button>',
    ),
    frame(
      'filled',
      'Cart · Filled',
      400,
      `
      <button data-tondo-on="key:d" data-tondo-action="overlay:details">Details</button>
      <button data-tondo-on="key:m" data-tondo-action="navigate:deleted">Pay</button>`,
    ),
    frame(
      'details',
      'Order details',
      800,
      `
      <button data-tondo-on="key:s" data-tondo-action="swap-overlay:shipping">Shipping</button>
      <button data-tondo-on="key:m" data-tondo-action="overlay:deleted">Missing</button>
      <button data-tondo-on="key:Enter" data-tondo-action="close-overlay">Close</button>`,
    ),
    frame('shipping', 'Shipping details', 1200, '<button>Done</button>'),
    frame('deleted', 'Payment', 1600, '<button>Pay</button>'),
  ],
  createdAt: 0,
  updatedAt: 0,
}

/* Count only runtime switches that make a document interactive. Its HTML
   can be visible a moment before its click and key triggers start working. */
async function ready(page: Page, count: number) {
  await page.waitForFunction(
    (n) => (window as unknown as Fixture).messages.filter((m) => m.type === 'tondo:proto-result' && m.on).length >= n,
    {},
    count,
  )
}

describe.skipIf(!findBrowserPath())('testing a prototype over the editor', { timeout: 30_000 }, () => {
  const pages = pagePerTest()

  async function play(width: number, mode: 'test' | 'present' | 'standalone' | 'slides' = 'test') {
    const page = await pages.open()
    await page.setViewport({ width, height: 660 })
    await page.goto(fixtureUrl('prototype.html'))
    await page.waitForFunction(() => (window as unknown as Fixture).fixtureReady)
    await page.evaluate(
      (data, kind) => {
        const fixture = window as unknown as Fixture
        fixture.seed(data)
        fixture.mountStage(kind !== 'present')
        if (kind === 'standalone' || kind === 'slides')
          fixture.playSynced('cart', kind === 'slides' ? data.frames : undefined)
        else fixture.play('cart')
      },
      canvas,
      mode,
    )
    await ready(page, 1)
    return page
  }

  it.each([320, 1280])(
    'identifies the reached screen and top overlay at %ipx, including swaps and Escape',
    async (width) => {
      const page = await play(width)
      const current = () => page.$eval('[data-proto-current]', (el) => el.textContent)
      const overlay = () => page.$eval('[data-proto-current-overlay]', (el) => el.textContent)
      expect(await current()).toBe('Cart · Empty')
      const cart = await page.$('iframe[data-tondo-proto-frame="cart"]')
      const cartFrame = await cart?.contentFrame()
      await cartFrame!.click('button')
      await ready(page, 2)
      await page.waitForSelector('[data-proto-screen="filled"][data-proto-role="still"]')
      expect(await current()).toBe('Cart · Filled')
      await page.keyboard.press('d')
      await ready(page, 3)
      expect(await overlay()).toBe('Order details')
      await page.keyboard.press('s')
      await ready(page, 4)
      expect(await overlay()).toBe('Shipping details')
      expect(await current()).toBe('Cart · Filled')
      expect(
        await page.$$eval('[data-proto-bar], [data-proto-pager]', (els) =>
          els.every((el) => el.scrollWidth <= el.clientWidth),
        ),
      ).toBe(true)
      await page.focus('[data-proto-frame-menu]')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-proto-menu]')
      expect(await page.$eval('[data-proto-menu]', (el) => el.textContent)).toContain('Flow · 4')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-proto-menu]', { hidden: true })
      expect(await overlay()).toBe('Shipping details')
      await page.keyboard.press('Escape')
      await ready(page, 5)
      expect(await page.$('[data-proto-current-overlay]')).toBeNull()
      expect(await current()).toBe('Cart · Filled')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => (window as unknown as Fixture).playerClosed)
    },
  )

  it('keeps the active document on a broken link, clears the warning on success and returns to editing', async () => {
    const page = await play(360)
    await page.keyboard.press('ArrowRight')
    await ready(page, 2)
    const filled = await page.$('iframe[data-tondo-proto-frame="filled"]')
    await page.evaluate((data) => (window as unknown as Fixture).seed(data), {
      ...canvas,
      frames: canvas.frames.filter((f) => f.id !== 'deleted'),
    })
    await page.keyboard.press('m')
    await page.waitForSelector('[role="alert"]')
    expect(await page.$eval('div[role="alert"]', (el) => el.innerText)).toContain('Missing screen\ndeleted')
    expect(await filled!.evaluate((el) => el.isConnected)).toBe(true)
    await page.keyboard.press('d')
    await ready(page, 3)
    expect(await page.$('[role="alert"]')).toBeNull()
    await page.keyboard.press('m')
    await page.waitForSelector('[role="alert"]')
    expect(await page.$eval('div[role="alert"]', (el) => el.innerText)).toContain('Missing overlay\ndeleted')
    await page.focus('[aria-label="Dismiss"]')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role="alert"]', { hidden: true })
    await page.keyboard.press('m')
    await page.waitForSelector('[role="alert"]')
    expect(await page.$eval('div[role="alert"]', (el) => el.innerText)).toContain('Missing overlay')
    expect(await page.$('[data-proto-overlay="details"]')).not.toBeNull()
    await page.focus('[aria-label="Back to editor"]')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => (window as unknown as Fixture).playerClosed)
  })

  it.each(['present', 'standalone', 'slides'] as const)('leaves %s playback alone', async (mode) => {
    const page = await play(800, mode)
    expect(await page.$('[aria-label="Back to editor"], [data-proto-pager] [data-proto-frame-menu]')).toBeNull()
    expect(await page.$eval('[data-proto-bar] [data-proto-current]', (el) => el.textContent)).toBe('Cart · Empty')
  })
})
