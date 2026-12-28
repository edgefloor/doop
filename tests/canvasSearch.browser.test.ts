import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, startServer, type Server } from './harness'

describe.skipIf(!findBrowserPath())('global canvas search', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  let owner: Client
  let page: Page
  let oldest: string
  let shared: string
  const field = 'input[aria-label="Search canvases"]'
  const trigger = 'button[aria-label^="Search canvases ("]'
  const active = '[role="option"][aria-selected="true"]'

  beforeAll(async () => {
    const email = 'lina@search.test'
    server = await startServer({ ADMIN_EMAILS: email })
    web = await serveBuilt({
      '/api': { target: server.base },
      '/i/': { target: server.base },
      '/ws': { target: `ws://localhost:${server.port}`, ws: true },
    })
    owner = await new Client(server).signUp(email, 'Lina')
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    const friend = await new Client(server).signUp('jo@search.test', 'Jo Santos')
    const workspaceId = (await (await owner.post('/api/workspaces', { name: 'Café Lisboa' })).json()).id
    oldest = (await (await owner.post('/api/canvases', { name: 'Launch', workspaceId })).json()).id
    for (let i = 1; i <= 25; i++) await owner.post('/api/canvases', { name: 'Launch' })
    shared = (await (await friend.post('/api/canvases', { name: 'Launch' })).json()).id
    expect((await friend.post('/api/canvases/' + shared + '/members', { email })).ok).toBe(true)
  }, 60_000)

  afterAll(async () => {
    await server?.stop()
    await web?.close()
  })

  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1280, height: 800 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
  })

  it('reaches the oldest duplicate by keyboard, including rows beyond the initial batch', async () => {
    await page.goto(web.origin)
    await page.waitForSelector('[data-slot="tile"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('k')
    await page.keyboard.up('Control')
    await page.waitForSelector(field + ':focus')
    await page.keyboard.type('Launch')
    await page.waitForSelector(active + '[aria-setsize="27"]')
    expect(await page.$$eval('[role="option"]', (els) => els.length)).toBeLessThan(27)
    await page.mouse.move(380, 330)
    await page.keyboard.press('PageUp')
    for (let i = 0; i < 5; i++) await page.keyboard.press('PageDown')
    await page.waitForSelector(active + '[aria-posinset="27"]')
    expect(
      await page.$eval(active, (el) => {
        const row = el.getBoundingClientRect()
        const box = el.parentElement!.getBoundingClientRect()
        return (
          row.top >= box.top &&
          row.bottom <= box.bottom + 1 &&
          document.activeElement?.getAttribute('aria-activedescendant') === el.id
        )
      }),
    ).toBe(true)
    expect(await page.$eval(active, (el) => el.textContent)).toContain('Café Lisboa')
    await page.$eval(field, (el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, isComposing: true, key: 'Enter' }))
    })
    await page.waitForSelector(field + ':focus')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-title-input]')
    expect(new URL(page.url()).pathname).toBe('/c/' + oldest)
  })

  it('keeps queries during failure and retry, and resets scroll and selection on a new query', async () => {
    let fail = true
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (fail && new URL(request.url()).pathname === '/api/canvases') {
        void request.respond({ status: 503, body: '{}' })
      } else void request.continue()
    })
    await page.goto(web.origin + '/connections')
    await page.locator(trigger).click()
    await page.waitForSelector(field + ':focus')
    await page.keyboard.type('Launch')
    await page.waitForSelector('[role="alert"]')
    fail = false
    await page.locator('::-p-aria(Try again[role="button"])').click()
    await page.waitForSelector(active + '[aria-setsize="27"]')
    await page.keyboard.press('PageDown')
    await page.keyboard.press('PageDown')
    await page.keyboard.type(' cafe')
    await page.waitForSelector(active + '[aria-setsize="1"]')
    expect(await page.$eval('[role="listbox"]', (el) => el.scrollTop)).toBe(0)
    await page.keyboard.type(' [')
    await page.waitForSelector('[role="option"]', { hidden: true })
    expect(await page.$eval(field, (el) => el.hasAttribute('aria-activedescendant'))).toBe(false)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-slot="modal"]', { hidden: true })
    await page.waitForSelector(trigger + ':focus')
    expect(new URL(page.url()).pathname).toBe('/connections')
  })

  it('opens the intended shared duplicate by owner from the phone drawer', async () => {
    await page.setViewport({ width: 320, height: 600, isMobile: true, hasTouch: true })
    await page.goto(web.origin)
    await page.locator('button[aria-label="Show sidebar"]').click()
    await page.locator('[role="dialog"] ' + trigger).click()
    await page.waitForSelector(field + ':focus')
    await page.keyboard.type('Santos launch')
    await page.waitForSelector(active + '[aria-setsize="1"]')
    expect(await page.$eval(active, (el) => el.textContent)).toContain('Jo Santos')
    expect(await page.$eval('[data-slot="modal"]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.$eval(active, async (el) => {
      await Promise.all(
        el
          .closest('[data-slot="modal"]')!
          .getAnimations()
          .map((anim) => anim.finished),
      )
    })
    await page.tap(active)
    await page.waitForSelector('[data-title-input]')
    expect(new URL(page.url()).pathname).toBe('/c/' + shared)
  })

  it('cannot open a locally trashed canvas by pasting its link', async () => {
    const canvases: { id: string; ownerId: string }[] = await (await owner.get('/api/canvases')).json()
    const key = 'tondo.trash.' + canvases.find((c) => c.id === oldest)!.ownerId
    await page.evaluateOnNewDocument((key, id) => localStorage.setItem(key, JSON.stringify([id])), key, oldest)
    await page.goto(web.origin)
    try {
      await page.waitForSelector('[data-slot="tile"]')
      await page.locator(trigger).click()
      await page.waitForSelector(field + ':focus')
      await page.keyboard.sendCharacter(web.origin + '/c/' + oldest)
      await page.waitForSelector('[role="option"]', { hidden: true })
      await page.keyboard.press('Enter')
      expect(new URL(page.url()).pathname).toBe('/')
      await page.locator('::-p-aria(Clear search[role="button"])').click()
      await page.waitForSelector(field + ':focus')
      await page.keyboard.type('Launch')
      await page.waitForSelector(active + '[aria-setsize="26"]')
    } finally {
      await page.evaluate((key) => localStorage.removeItem(key), key)
    }
  })
})
