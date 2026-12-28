import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer, screenshotPath } from './browser'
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

  it('keeps the draft through a disconnect and guards a reviewed edit against another change', async () => {
    const peer = await pages.open()
    await peer.goto(web.origin)
    const { id, canvasId }: { id: string; canvasId: string } = await peer.evaluate(
      async (html) => {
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
          email: 'camille@example.test',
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
    )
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
    const edit = async (target: string, value: string) => {
      await page.focus(target)
      await page.$eval(target, (el) => (el as HTMLTextAreaElement).select())
      await page.keyboard.sendCharacter(value)
      expect(await page.$eval(target, (el) => (el as HTMLTextAreaElement).value)).toBe(value)
    }
    await edit(field, local)
    await page.setOfflineMode(true)
    await page.evaluate(() => window.dispatchEvent(new Event('drop-room')))
    await page.waitForSelector('button::-p-text(Discard draft)')
    await page.screenshot({ path: screenshotPath('offline.png') })
    const write = (html: string) =>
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
    await write(remote)
    await page.setOfflineMode(false)
    await page.waitForFunction(() => !document.body.textContent?.includes('Reconnecting…'))
    const review = 'button[aria-label="Review unsaved drafts (1)"]'
    const modal = '[data-slot="modal"][data-state="open"]'
    const draft = modal + ' textarea[aria-label="Your draft"]'
    const saved = modal + ' label textarea[readonly]'
    const value = (selector: string) => page.$eval(selector, (el) => (el as HTMLTextAreaElement).value)
    const apply = async () => {
      await page.locator(modal + ' button::-p-text(Apply draft)').click()
      await page.locator('[role="alertdialog"] button::-p-text(Apply draft)').click()
    }
    await page.locator('button[aria-label="Main menu"]').click()
    await page.locator('[role="menuitem"]::-p-text(Go to files)').click()
    await page.locator('[role="alertdialog"] button::-p-text(Cancel)').click()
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
    await edit(draft, firstMerge)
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
    await page.waitForFunction((selector) => document.querySelector(selector)?.getAnimations().length === 0, {}, modal)
    expect(await page.$('[data-slot="toast"]')).toBeNull()
    await page.screenshot({ path: screenshotPath('phone.png') })
    expect(await page.$eval(modal, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const newer = remote.replace('Friday', 'Thursday')
    await write(newer)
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
    await edit(draft, final)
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
    const last = final.replace('Autumn', 'Winter')
    await edit(field, last)
    await page.waitForSelector(review)
    await page.locator('button::-p-text(Try again)').click()
    await page.waitForSelector('::-p-text(The saved HTML already matches your draft.)')
    await page.waitForFunction(() => document.querySelector('[data-slot="toast"]')?.getAnimations().length === 0)
    await page.screenshot({ path: screenshotPath('matched.png') })
    expect(await page.$(review)).toBeNull()
    expect(answers).toEqual([200, 409])
    await page.goto(`${web.origin}/c/${canvasId}?frame=${id}`)
    await page.waitForSelector(field)
    expect(await value(field)).toBe(last)
  }, 60_000)
})
