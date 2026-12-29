import { symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness'
import { findBrowserPath } from '../server/screenshot'
import { browserRig, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('mobile guest canvas', () => {
  const pages = pagePerTest()

  it('reveals the canvas controls when the account sheet is swiped down and hides them again on swipe up', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 390, height: 664, isMobile: true, hasTouch: true })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    const frame = canvasFrame({ id: 'hero', name: 'Hero', x: 0, y: 0, width: 240, height: 360 })
    await openCanvasPage(page, [frame], '?fixtureGuest', { role: 'view' })
    expect(await page.evaluate(() => document.body.innerText)).toContain('Sign in to see comments.')
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('1 online')
    const handle = await page.waitForSelector('button[aria-controls="guest-account-actions"]', { visible: true })
    const zoom = await page.waitForSelector('button[aria-label="Zoom in"]')
    const cursor = await page.waitForSelector('button[aria-label="Select"]')
    async function swipe(distance: number) {
      const point = await handle!.clickablePoint()
      const touch = await page.touchscreen.touchStart(point.x, point.y)
      await touch.move(point.x, point.y + distance)
      await touch.end()
    }
    expect(await zoom!.isVisible()).toBe(false)
    expect(await cursor!.isVisible()).toBe(false)
    await swipe(60)
    await page.waitForSelector('[aria-controls="guest-account-actions"][aria-expanded="false"]')
    await zoom!.tap()
    await cursor!.tap()
    expect(await cursor!.evaluate((button) => button.getAttribute('aria-pressed'))).toBe('true')
    await swipe(-60)
    await page.waitForSelector('[aria-controls="guest-account-actions"][aria-expanded="true"]')
    expect(await zoom!.isVisible()).toBe(false)
    expect(await cursor!.isVisible()).toBe(false)
  }, 30_000)
})

describe.skipIf(!findBrowserPath())('shared canvas guest authentication', () => {
  const pages = pagePerTest()
  // The reviewer signs in. Keep their session out of the signed-out checks.
  const reviewerPages = pagePerTest()
  let server: Server
  let url: string
  let privateUrl: string
  let deckUrl: string
  let owner: Client

  beforeAll(async () => {
    server = await startServer({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'only-used-for-this-isolated-browser-test',
    })
    symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'junction')
    owner = new Client(server)
    await owner.signUp('owner@example.test', 'Owner')
    const canvas = await (await owner.post('/api/canvases', { name: 'Shared design' })).json()
    await owner.patch(`/api/canvases/${canvas.id}`, { linkAccess: 'view' })
    const add = async (name: string) =>
      (
        await (
          await owner.post(`/api/canvases/${canvas.id}/frames`, {
            name,
            width: 390,
            height: 844,
            html: `<button>${name}</button>`,
          })
        ).json()
      ).id as string
    const hero = await add('Hero')
    await add('Alternate')
    const ticket = await add('Ticket')
    deckUrl = `${server.base}/c/${canvas.id}/proto?slide=${ticket}&slide=${hero}`
    url = `${server.base}/c/${canvas.id}`
    const locked = await (await owner.post('/api/canvases', { name: 'Private design' })).json()
    await owner.post(`/api/canvases/${locked.id}/frames`, { name: 'Hero' })
    privateUrl = `${server.base}/c/${locked.id}`
  }, 60_000)
  afterAll(() => server?.stop())

  it('serves the Tondo web app without an App Store banner on a desktop-mode iPad', async () => {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1.15' },
    })
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<title>Tondo')
    expect(html).not.toMatch(/apple-itunes-app|app-argument=/i)
  })

  it("plays the prototype link signed out, and asks a private canvas's visitor to sign in", async () => {
    const page = await pages.open()
    await page.goto(`${url}/proto`)
    await page.waitForSelector('[data-prototype-player]', { visible: true })
    expect(await page.$('input[autocomplete="email"]')).toBeNull()

    await page.goto(`${privateUrl}/proto`)
    await page.waitForSelector('input[autocomplete="email"]', { visible: true })
    expect(await page.$('[data-prototype-player]')).toBeNull()
  }, 30_000)

  it('keeps the chosen sequence through touch, reload and restart without granting canvas access', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(deckUrl)
    const shown = (name: string) =>
      page.waitForSelector(`[data-proto-role="still"] iframe[title="${name}"]`, { visible: true })
    await shown('Ticket')
    expect(await page.$('[data-proto-comments]')).toBeNull()
    expect(await page.$eval('[data-proto-count]', (el) => el.textContent)).toBe('1 / 2')
    const next = await page.waitForSelector('[aria-label="Next frame"]')
    await next!.tap()
    await shown('Hero')
    expect(new URL(page.url()).searchParams.getAll('slide')).toEqual(new URL(deckUrl).searchParams.getAll('slide'))
    await page.reload()
    await shown('Hero')
    await page.tap('[data-proto-frame-menu]')
    await page.waitForSelector('[data-proto-jump]')
    expect(await page.$$eval('[data-proto-jump]', (items) => items.map((item) => item.textContent))).toEqual([
      '1Ticket',
      '2Hero',
    ])
    await page.locator('[role="menuitem"] ::-p-text(Restart presentation)').click()
    await shown('Ticket')
    expect(page.url()).toBe(deckUrl)
    const ticket = new URL(deckUrl).searchParams.get('slide')
    await owner.patch(`/api/frames/${ticket}`, { hidden: true })
    try {
      await shown('Hero')
      expect(await page.$eval('[data-proto-count]', (el) => el.textContent)).toBe('2 / 2')
      await page.tap('[data-proto-frame-menu]')
      const missing = await page.waitForSelector('[data-proto-menu] [role="menuitemradio"][aria-disabled="true"]')
      expect(await missing!.evaluate((row) => row.textContent)).toBe('1Unavailable')
      expect(await missing!.$('img')).toBeNull()
    } finally {
      await owner.patch(`/api/frames/${ticket}`, { hidden: false })
    }
    await page.reload()
    await shown('Hero')
    expect(await page.$eval('[data-proto-count]', (el) => el.textContent)).toBe('2 / 2')
    await page.goto(`${url}/proto?slide=deleted`)
    await page.waitForSelector('::-p-text(None of the screens)')
    expect(await page.$('[data-prototype-player]')).toBeNull()
    await page.goto(`${privateUrl}/proto${new URL(deckUrl).search}`)
    await page.waitForSelector('input[autocomplete="email"]', { visible: true })
    expect(await page.$('[data-prototype-player]')).toBeNull()
  }, 30_000)
  it('follows a comment through phone sign-in, reply, resolution and reopening the same link', async () => {
    const owner = await new Client(server).signUp('host@example.test', 'Mira')
    const reviewer = await new Client(server).signUp('reviewer@example.test', 'Sam')
    await reviewer.put('/api/me/onboarding', { role: null, intent: null })
    const canvas = await (await owner.post('/api/canvases', { name: 'Summer departures' })).json()
    await owner.patch(`/api/canvases/${canvas.id}`, { linkAccess: 'comment' })
    const frame = await (
      await owner.post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Trip detail',
        width: 390,
        height: 620,
        html: '<body><p>Alpine crossing</p></body>',
      })
    ).json()
    const root = await (
      await owner.post(`/api/frames/${frame.id}/comments`, {
        selector: 'body',
        snippet: '',
        text: 'Check the price per person.',
        x: 340,
        y: 550,
      })
    ).json()
    const link = `${server.base}/c/${canvas.id}?frame=${frame.id}&comment=${root.id}`
    const page = await reviewerPages.open()
    await page.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true })
    await page.goto(link)
    await page.waitForSelector('#guest-account-actions')
    expect(await page.evaluate(() => document.body.innerText)).toContain('Sign in to read this thread.')
    expect(await page.$('[data-comment-pin]')).toBeNull()
    await page.locator('#guest-account-actions button::-p-text(Sign in)').click()
    await page.locator('[role="dialog"] input[autocomplete="email"]').fill('reviewer@example.test')
    await page.type('input[type="password"]', 'password12345')
    await page.locator('form button[type=submit]').click()
    const thread = '[data-comment-popover]'
    await page.waitForSelector(`${thread} textarea`, { visible: true })
    expect(await page.$eval(thread, (el) => el.textContent)).toContain(root.text)
    await page.tap(`${thread} textarea`)
    await page.keyboard.type('The price now includes the unit.')
    // Tap directly. Scrolling the button into view would mask a clipped popover.
    const action = async (label: string) => {
      const point = await page.$eval(
        thread,
        (el, label) => {
          const btn = [...el.querySelectorAll('button')].find((button) => button.textContent === label)!
          const box = btn.getBoundingClientRect()
          const x = box.left + box.width / 2
          const y = box.top + box.height / 2
          return { x, y, reachable: btn.contains(document.elementFromPoint(x, y)) }
        },
        label,
      )
      expect(point.reachable).toBe(true)
      await page.touchscreen.tap(point.x, point.y)
    }
    await action('Reply')
    await page.waitForFunction(() =>
      document.querySelector('[data-comment-popover]')?.textContent?.includes('includes the unit.'),
    )
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-comment-popover] button')].some(
        (b) => b.textContent === 'Resolve' && !b.disabled,
      ),
    )
    await action('Resolve')
    await page.waitForSelector(`${thread} [role="status"]`)
    await owner.patch(`/api/canvases/${canvas.id}`, { linkAccess: 'view' })
    await page.goto(link)
    await page.waitForSelector(`${thread} [role="status"]`)
    expect(await page.$eval(thread, (el) => el.textContent)).toContain('includes the unit.')
    expect(await page.$(`${thread} textarea`)).toBeNull()
    expect(await page.$(`${thread} [aria-label="Copy link to comment"]`)).toBeTruthy()
    await page.tap('[data-comment-pin] button')
    await page.waitForSelector('[data-comment-pin]', { hidden: true })
  }, 45_000)

  it('keeps the entered fields and verification result across rotation, canvas shortcuts and a signed-out session check', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 820, height: 1080, isMobile: true, hasTouch: true })
    await page.goto(url)
    await page.locator('#guest-account-actions button::-p-text(Sign up)').click()
    // The form is mounted only after the server returns the available sign-in methods.
    await page.locator('[role="dialog"] input[autocomplete="name"]').fill('Reader')
    await page.type('[autocomplete="email"]', 'reader@example.test')
    await page.type('[autocomplete="new-password"]', 'reading-is-great')
    await page.keyboard.down('Meta')
    await page.keyboard.press('k')
    await page.keyboard.up('Meta')
    await page.keyboard.down('Control')
    await page.keyboard.press('k')
    await page.keyboard.up('Control')
    expect(await page.$$('[role="dialog"]')).toHaveLength(1)
    await page.setViewport({ width: 1080, height: 820, isMobile: true, hasTouch: true })
    await page.waitForSelector('[data-guest-auth="signup"]', { visible: true })
    expect(await page.$eval('input[autocomplete="email"]', (input) => input.value)).toBe('reader@example.test')

    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/auth/sign-up/email') {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ token: null, user: { name: 'Reader', email: 'reader@example.test', id: 'reader' } }),
        })
      } else if (new URL(request.url()).pathname !== '/api/auth/get-session') {
        void request.continue()
      }
    })
    const recheck = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/auth/get-session')
    const checked = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/get-session')
    await page.locator('form button[type=submit]').click()
    const pending = await recheck
    await page.waitForFunction(() =>
      document
        .querySelector('[role="dialog"]')
        ?.textContent?.includes('we sent a verification link to reader@example.test'),
    )
    await pending.continue()
    expect(await (await checked).json()).toBeNull()
    expect(await page.$('[role="dialog"] input[autocomplete="email"]')).toBeTruthy()
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-guest-auth') === 'signup')
  }, 30_000)
})
