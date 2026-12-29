import type { Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer, screenshotPath } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'
import { freePort, startServer, type Server } from './harness'

const field = 'textarea[aria-label="Edit the HTML"]'
const local = '<main>\n  <h1>Autumn collection</h1>\n  <p>Opens Saturday</p>\n</main>'
const remote = '<main>\n  <h1>New collection</h1>\n  <p>Opens Friday</p>\n</main>'

describe.skipIf(!findBrowserPath())('interrupted HTML edit', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  beforeAll(async () => {
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: web.origin })
  }, 60_000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })

  let accounts = 0
  async function createCanvas() {
    const peer = await pages.open()
    await peer.goto(web.origin)
    const { id, canvasId }: { id: string; canvasId: string } = await peer.evaluate(
      async (html, email) => {
        async function send(url: string, body: object, method = 'POST') {
          const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
          if (!response.ok) throw new Error(await response.text())
          return response.json()
        }
        await send('/api/auth/sign-up/email', {
          name: 'Camille',
          email,
          password: 'password12345',
        })
        await send('/api/me/onboarding', { role: null, intent: null }, 'PUT')
        const canvas = await send('/api/canvases', { name: 'Seasonal launch' })
        return send(`/api/canvases/${canvas.id}/frames`, {
          name: 'Storefront',
          html,
          width: 420,
          height: 280,
          x: 0,
          y: 0,
        })
      },
      remote.replace('Friday', 'Saturday'),
      `camille-${++accounts}@example.test`,
    )
    return { id, canvasId, peer }
  }

  async function openEditor() {
    const { id, canvasId, peer } = await createCanvas()
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          window.addEventListener('drop-room', () => this.close(), { once: true })
        }
      }
    })
    await page.goto(`${web.origin}/c/${canvasId}?frame=${id}`)
    await page.waitForSelector(field)
    return { page, id, canvasId, peer }
  }

  const review = 'button[aria-label="Review unsaved drafts (1)"]'
  const modal = '[data-slot="modal"][data-state="open"]'
  const draft = modal + ' textarea[aria-label="Your draft"]'
  const cancel = '[role="alertdialog"] button::-p-text(Cancel)'
  const leave = '[role="alertdialog"] button::-p-text(Leave canvas)'
  function settled(page: Page, selector: string) {
    return page.waitForFunction((target) => document.querySelector(target)?.getAnimations().length === 0, {}, selector)
  }

  async function edit(page: Page, target: string, value: string) {
    await page.focus(target)
    await page.$eval(target, (el) => (el as HTMLTextAreaElement).select())
    await page.keyboard.sendCharacter(value)
    expect(await page.$eval(target, (el) => (el as HTMLTextAreaElement).value)).toBe(value)
  }

  const write = (peer: Page, id: string, html: string) =>
    peer.evaluate(
      async (id, html) => {
        const response = await fetch('/api/frames/' + id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html }),
        })
        if (!response.ok) throw new Error(await response.text())
        return response.json()
      },
      id,
      html,
    )

  async function interrupt(page: Page) {
    await edit(page, field, local)
    await page.setOfflineMode(true)
    await page.evaluate(() => window.dispatchEvent(new Event('drop-room')))
    await page.waitForSelector('button::-p-text(Discard draft)')
  }

  async function loseNextReply(page: Page, id: string) {
    const answers: number[] = []
    page.on('response', (response) => {
      if (response.request().method() === 'PATCH' && response.url().endsWith('/api/frames/' + id))
        answers.push(response.status())
    })
    await page.evaluate(() => {
      const send = window.fetch
      window.fetch = async (input, init) => {
        const answer = await send(input, init)
        if (init?.method === 'PATCH' && String(input).startsWith('/api/frames/')) {
          window.fetch = send
          throw new TypeError('Lost response')
        }
        return answer
      }
    })
    return answers
  }

  it('keeps the draft through a disconnect and guards a reviewed edit against another change', async () => {
    const { page, peer, id, canvasId } = await openEditor()
    await interrupt(page)
    await page.screenshot({ path: screenshotPath('offline.png') })
    await write(peer, id, remote)
    await page.setOfflineMode(false)
    await page.waitForFunction(() => !document.body.textContent?.includes('Reconnecting…'))
    const saved = modal + ' label textarea[readonly]'
    const value = (selector: string) => page.$eval(selector, (el) => (el as HTMLTextAreaElement).value)
    const apply = async () => {
      await page.locator(modal + ' button::-p-text(Apply draft)').click()
      await page.locator('[role="alertdialog"] button::-p-text(Apply draft)').click()
    }
    await page.locator('button[aria-label="Main menu"]').click()
    await page.locator('[role="menuitem"]::-p-text(Go to files)').click()
    await page.locator(cancel).click()
    expect(await value(field)).toBe(local)
    await page.locator(review).click()
    await page.locator(modal + ' button::-p-text(Try again)').click()
    await page.waitForSelector(saved)
    expect(await value(draft)).toBe(local)
    expect(await value(saved)).toBe(remote)
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => a.effect?.getTiming().iterations === Infinity || a.playState !== 'running'),
    )
    await page.screenshot({ path: screenshotPath('conflict.png') })
    const firstMerge = local.replace('Saturday', 'Friday')
    await edit(page, draft, firstMerge)
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    await page.locator(`[data-slot="panel"]:has(${field}) button[aria-label="Close"]`).click()
    await page.waitForSelector(field, { hidden: true })
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    // The open Agents rail becomes a sheet when the layout changes.
    await page.waitForSelector('[data-slot="sheet-content"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-slot="sheet-content"]', { hidden: true })
    await page.waitForSelector(review, { visible: true })
    await page.screenshot({ path: screenshotPath('phone-bar.png') })
    await page.tap(review)
    await page.waitForSelector(draft)
    expect(await value(draft)).toBe(firstMerge)
    await settled(page, modal)
    expect(await page.$('[data-slot="toast"]')).toBeNull()
    await page.screenshot({ path: screenshotPath('phone.png') })
    expect(await page.$eval(modal, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const newer = remote.replace('Friday', 'Thursday')
    await write(peer, id, newer)
    await apply()
    await page.waitForFunction(
      (selector, html) => document.querySelector<HTMLTextAreaElement>(selector)?.value === html,
      {},
      saved,
      newer,
    )
    expect(await value(draft)).toBe(firstMerge)
    await page.waitForSelector(modal + ' [role="status"]::-p-text(This frame changed again)')
    await page.screenshot({ path: screenshotPath('conflict-again.png') })
    const final = firstMerge.replace('Friday', 'Thursday')
    await edit(page, draft, final)
    await apply()
    await page.waitForSelector(review, { hidden: true })
    await page.waitForSelector(modal, { hidden: true })
    await page.setViewport({ width: 1440, height: 900, hasTouch: true })
    await page.goto(`${web.origin}/c/${canvasId}?frame=${id}`)
    await page.waitForSelector(field)
    expect(await value(field)).toBe(final)
    const preview = await page.waitForSelector('iframe[title="Storefront"]')
    await (await preview!.contentFrame())!.waitForSelector('::-p-text(Opens Thursday)')
    await page.screenshot({ path: screenshotPath('returned.png') })

    /* The server commits, but the client never receives the reply. A retry
       should meet the version check and recognize the exact saved source. */
    const answers = await loseNextReply(page, id)
    const last = final.replace('Autumn', 'Winter')
    await edit(page, field, last)
    await page.waitForSelector(review)
    await page.locator('button::-p-text(Try again)').click()
    await page.waitForSelector('::-p-text(The saved HTML already matches your draft.)')
    await settled(page, '[data-slot="toast"]')
    await page.screenshot({ path: screenshotPath('matched.png') })
    expect(await page.$(review)).toBeNull()
    expect(answers).toEqual([200, 409])
    await page.goto(`${web.origin}/c/${canvasId}?frame=${id}`)
    await page.waitForSelector(field)
    expect(await value(field)).toBe(last)
  }, 60_000)

  it('keeps a copy when the canvas disappears and offers a working exit', async () => {
    const { page, peer, canvasId } = await openEditor()
    await page
      .browserContext()
      .overridePermissions(web.origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'])
    await interrupt(page)
    const deleted = await peer.evaluate(
      async (id) => (await fetch('/api/canvases/' + id, { method: 'DELETE' })).ok,
      canvasId,
    )
    expect(deleted).toBe(true)
    await page.setOfflineMode(false)
    await page.waitForSelector('[data-slot="auth-card"]')
    await page.screenshot({ path: screenshotPath('missing.png') })
    const back = 'button::-p-text(Back to your canvases)'
    await page.locator(back).click()
    await page.locator(cancel).click()
    const recover = 'button[aria-label="Review draft"]'
    await page.focus(recover)
    await page.keyboard.press('Enter')
    await page.waitForSelector(draft)
    expect(
      await page.$eval(draft, (el) => [(el as HTMLTextAreaElement).value, (el as HTMLTextAreaElement).readOnly]),
    ).toEqual([local, true])
    expect(await page.$(modal + ' [data-slot="modal-actions"]')).toBeNull()
    await settled(page, modal)
    await page.locator(modal + ' button::-p-text(Copy)').click()
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.textContent?.includes('Copied'),
      {},
      modal,
    )
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(local)
    await page.screenshot({ path: screenshotPath('missing-copy.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector(recover + ':focus')
    await page.setViewport({ width: 360, height: 740, hasTouch: true })
    await page.tap(recover)
    await settled(page, modal)
    expect(await page.$eval(modal, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: screenshotPath('missing-phone.png') })
    await page.tap(modal + ' button[aria-label="Close"]')
    await page.locator(back).click()
    await page.waitForSelector(leave)
    await settled(page, '[role="alertdialog"]')
    await page.screenshot({ path: screenshotPath('missing-leave.png') })
    await page.locator(leave).click()
    await page.waitForFunction(() => location.pathname === '/' && !document.querySelector('[data-slot="auth-card"]'))
  }, 30_000)

  it('keeps the second review open when an earlier retry completes', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    const first = canvasFrame({ id: 'a', name: 'Storefront', x: 0, y: 0, width: 320, height: 240 })
    const second = { ...first, id: 'b', name: 'Checkout', x: 400 }
    await openCanvasPage(page, [first, second])
    await page.evaluate(
      (frame) => {
        const send = window.fetch
        let patches = 0
        window.fetch = async (input, init) => {
          if (init?.method !== 'PATCH' || !String(input).startsWith('/api/frames/')) return send(input, init)
          if (++patches <= 2) throw new TypeError('Offline')
          await new Promise((resolve) => window.addEventListener('release-save', resolve, { once: true }))
          return Response.json({ ...frame, updatedAt: 1 })
        }
      },
      { ...first, html: local },
    )
    await page.click('div:has(iframe[title="Storefront"]) > [data-frame-title]')
    await page.waitForSelector(field)
    await edit(page, field, local)
    await page.waitForSelector(review)
    await page.click('div:has(iframe[title="Checkout"]) > [data-frame-title]')
    await page.waitForFunction(
      (selector, html) => document.querySelector<HTMLTextAreaElement>(selector)?.value === html,
      {},
      field,
      second.html,
    )
    await edit(page, field, remote)
    await page.locator('button[aria-label="Review unsaved drafts (2)"]').click()
    expect(await page.$eval(draft, (el) => (el as HTMLTextAreaElement).value)).toBe(local)
    await page.locator(modal + ' button::-p-text(Try again)').click()
    await page.waitForSelector(modal + ' textarea[readonly]')
    await page.keyboard.press('Escape')
    await page.locator(review).click()
    const revised = remote.replace('Friday', 'Monday')
    await edit(page, draft, revised)
    await page.evaluate(() => window.dispatchEvent(new Event('release-save')))
    await page.waitForFunction((html) => window.canvasPageHarness.frameHtml('a') === html, {}, local)
    await settled(page, modal)
    await page.screenshot({ path: screenshotPath('second-draft.png') })
    expect(await page.$eval(draft + ':focus', (el) => (el as HTMLTextAreaElement).value)).toBe(revised)
  }, 20_000)

  it('protects the same draft through cancelled Back and Forward and honors both exits', async () => {
    const { canvasId, id } = await createCanvas()
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(web.origin)
    const listed = 'button ::-p-text(Seasonal launch)'
    await page.locator(listed).click()
    await page.waitForSelector('[data-frame-title]')
    await page.locator('button[aria-label="Main menu"]').click()
    await page.locator('[role="menuitem"]::-p-text(Go to files)').click()
    await page.waitForSelector(listed)
    async function openInspector() {
      await page.locator(`[data-row-key="${id}"]`).click()
      // Closing the Inspector in an earlier visit is a remembered preference.
      const inspect = 'button[aria-label="Inspect frame"]'
      await page.waitForSelector(field + ', ' + inspect)
      if (await page.$(inspect)) await page.locator(inspect).click()
      await page.waitForSelector(field)
    }
    const length = await page.evaluate(() => history.length)
    for (const exit of ['forward', 'back'] as const) {
      await page.goBack()
      await openInspector()
      expect(new URL(page.url()).pathname).toBe('/c/' + canvasId)
      const address = page.url()
      await page.setOfflineMode(true)
      await edit(page, field, local)
      await page.waitForSelector(review)
      await page.setOfflineMode(false)
      for (const step of ['back', 'forward'] as const) {
        await page.evaluate((step) => history[step](), step)
        await page.waitForSelector('[role="alertdialog"]')
        await page.waitForFunction((url) => location.href === url, {}, address)
        if (exit === 'forward') {
          await settled(page, '[role="alertdialog"]')
          await page.screenshot({ path: screenshotPath('history-' + step + '.png') })
        }
        await page.locator(cancel).click()
        expect(await page.$eval(field, (el) => (el as HTMLTextAreaElement).value)).toBe(local)
        expect(await page.evaluate(() => history.length)).toBe(length)
      }
      await page.evaluate((step) => history[step](), exit)
      await page.locator(leave).click()
      await page.waitForSelector(listed)
      expect(await page.evaluate(() => history.length)).toBe(length)
    }
    await page.goForward()
    await openInspector()
    expect(await page.$eval(field, (el) => (el as HTMLTextAreaElement).value)).toBe(
      remote.replace('Friday', 'Saturday'),
    )
    expect(await page.$(review)).toBeNull()
  }, 40_000)

  async function retryReview() {
    const editor = await openEditor()
    const { page } = editor
    await interrupt(page)
    await page.setOfflineMode(false)
    await page.waitForFunction(() => !document.body.textContent?.includes('Reconnecting…'))
    await page.locator(review).click()
    return editor
  }

  async function shortcut(page: Page, key: 'z' | 'y') {
    await page.keyboard.down('Control')
    await page.keyboard.press(key)
    await page.keyboard.up('Control')
  }

  it('keeps the only copy when a peer deletes the frame before the retry reply', async () => {
    const { page, id, peer } = await retryReview()
    await page.evaluate(() => {
      const send = window.fetch
      window.fetch = async (input, init) => {
        const answer = await send(input, init)
        if (init?.method === 'PATCH' && String(input).startsWith('/api/frames/') && answer.ok) {
          window.fetch = send
          document.body.dataset.held = 'true'
          await new Promise((resolve) => window.addEventListener('release-save', resolve, { once: true }))
        }
        return answer
      }
    })
    await page.locator(modal + ' button::-p-text(Try again)').click()
    await page.waitForSelector('body[data-held] iframe[title="Storefront"]')
    expect(await peer.evaluate(async (id) => (await fetch('/api/frames/' + id, { method: 'DELETE' })).ok, id)).toBe(
      true,
    )
    await page.waitForSelector('iframe[title="Storefront"]', { hidden: true })
    await page.evaluate(() => window.dispatchEvent(new Event('release-save')))
    await page.waitForSelector(review)
    await settled(page, modal)
    expect(
      await page.$eval(draft, (el) => [(el as HTMLTextAreaElement).value, (el as HTMLTextAreaElement).readOnly]),
    ).toEqual([local, true])
    expect(await page.$(modal + ' button::-p-text(Try again)')).toBeNull()
    await page.screenshot({ path: screenshotPath('removed-frame.png') })
    await page.keyboard.press('Escape')
    await page.locator('button[aria-label="Main menu"]').click()
    await page.locator('[role="menuitem"]::-p-text(Go to files)').click()
    await page.locator(cancel).click()
    await page.locator(review).click()
    expect(await page.$eval(draft, (el) => (el as HTMLTextAreaElement).value)).toBe(local)
  }, 30_000)

  it('offers the recovered text for review after a lost Undo reply and a room echo', async () => {
    const { page, id } = await retryReview()
    await page.locator(modal + ' button::-p-text(Try again)').click()
    await page.waitForSelector(modal, { hidden: true })
    const answers = await loseNextReply(page, id)
    await shortcut(page, 'z')
    await page.waitForSelector('::-p-text(Please try again)')
    const inverse = remote.replace('Friday', 'Saturday')
    await page.waitForFunction(
      (selector, html) => document.querySelector<HTMLTextAreaElement>(selector)?.value === html,
      {},
      field,
      inverse,
    )
    await shortcut(page, 'z')
    await page.locator(review).click()
    await settled(page, modal)
    expect(await page.$eval(draft, (el) => (el as HTMLTextAreaElement).value)).toBe(local)
    expect(await page.$eval(modal + ' label textarea', (el) => (el as HTMLTextAreaElement).value)).toBe(inverse)
    expect(answers).toEqual([200])
    await page.screenshot({ path: screenshotPath('lost-undo.png') })
  }, 30_000)

  it.each(['undo', 'redo'])(
    'preserves a peer edit racing a recovered draft’s %s',
    async (direction) => {
      const { page, id, peer } = await retryReview()
      await page.locator(modal + ' button::-p-text(Try again)').click()
      await page.waitForSelector(modal, { hidden: true })
      await page.waitForSelector(review, { hidden: true })
      const result = () =>
        page.waitForResponse(
          (response) => response.request().method() === 'PATCH' && response.url().endsWith('/api/frames/' + id),
        )
      if (direction === 'redo') {
        const undo = result()
        await shortcut(page, 'z')
        expect((await (await undo).json()).html).toBe(remote.replace('Friday', 'Saturday'))
        await page.evaluate(() => new Promise(requestAnimationFrame))
      }
      // Hold the conditional PATCH until a different editor has committed.
      await page.setRequestInterception(true)
      page.on('request', (request) => {
        if (request.method() === 'PATCH' && request.url().endsWith('/api/frames/' + id)) {
          void write(peer, id, remote).then(() => request.continue())
        } else void request.continue()
      })
      const replay = result()
      await shortcut(page, direction === 'undo' ? 'z' : 'y')
      expect((await replay).status()).toBe(409)
      await page.waitForSelector(`::-p-text(Can’t ${direction} this step)`)
      await settled(page, '[data-slot="toast"]')
      await page.screenshot({ path: screenshotPath('peer-' + direction + '.png') })
      await page.reload()
      await page.waitForSelector(field)
      expect(await page.$eval(field, (el) => (el as HTMLTextAreaElement).value)).toBe(remote)
    },
    30_000,
  )
})
