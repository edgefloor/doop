import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser.ts'
import { freePort, startServer, type Server } from './harness.ts'

describe.skipIf(!findBrowserPath())('Brand kits', () => {
  let web: BuiltServer
  let server: Server
  const pages = pagePerTest()
  beforeAll(async () => {
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: web.origin })
  }, 60000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })
  it('saves a kit, reopens it from the gallery and starts a canvas with its guide', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 375, height: 720 })
    await page.goto(web.origin)
    await page.evaluate(async () => {
      const headers = { 'Content-Type': 'application/json' }
      const signup = await fetch('/api/auth/sign-up/email', {
        headers,
        method: 'POST',
        body: JSON.stringify({ name: 'Designer', email: 'brand-kit-ui@test.dev', password: 'password12345' }),
      })
      if (!signup.ok) throw new Error(await signup.text())
      await fetch('/api/me/onboarding', { headers, method: 'PUT', body: JSON.stringify({ role: null, intent: null }) })
    })
    await page.goto(web.origin + '/brands')
    const press = async (label: string) => {
      await page
        .locator('::-p-aria([name="' + label + '"][role="button"])')
        .setTimeout(5000)
        .click()
    }
    await press('New brand kit')
    await press('Start from scratch')
    await page.locator('#brand-name').fill('Studio')
    await press('Add to Logos')
    await page.waitForSelector('input[type="file"][aria-label="Upload image"]')
    await page.$eval('input[type="file"][aria-label="Upload image"]', (input) => {
      const transfer = new DataTransfer()
      transfer.items.add(
        new File(['<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'], 'Mark.svg', {
          type: 'image/svg+xml',
        }),
      )
      const target = input as HTMLInputElement
      target.files = transfer.files
      target.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('img[alt="Mark.svg"]')?.naturalWidth)

    await page.locator('textarea[aria-label="Guidelines"]').fill('Use clear space.')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await press('Save kit')
    await page.waitForFunction(() => document.body.innerText.includes('Version 1 saved'))
    await page.reload()
    await page.waitForSelector('button[aria-label="Studio"]')
    const search = 'input[aria-label="Search brand kits"]'
    await page.locator(search).fill('missing kit')
    await page.waitForSelector('[data-slot="empty-state"][role="status"]')
    await press('Clear filters')
    expect(await page.$eval(search, (input) => input === document.activeElement)).toBe(true)
    await page.waitForSelector('button[aria-label="Studio"]')
    expect(await page.$$eval('[data-slot="tile"] button', (buttons) => buttons.length)).toBe(2)
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Studio')
    await page.keyboard.press('Enter')
    await page.waitForSelector('#brand-name')
    await press('Apply kit')
    await press('Create canvas')
    await page.waitForFunction(() => location.pathname.startsWith('/c/'))
    const saved = await page.evaluate(
      async () => (await (await fetch('/api/canvases/' + location.pathname.slice(3))).json()).guidelines,
    )
    expect(saved).toContainEqual(expect.objectContaining({ markdown: expect.stringContaining('Use clear space.') }))
    expect(saved).toContainEqual(expect.objectContaining({ markdown: expect.stringContaining('Mark.svg') }))
  }, 30000)
  it('previews the real frame, protects a newer edit and keeps it through a linked update', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1280, height: 840 })
    await page.goto(web.origin)
    const canvasId = await page.evaluate(async () => {
      async function send(path: string, body: unknown, method = 'POST') {
        const response = await fetch('/api/' + path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(await response.text())
        return response.json()
      }
      await send('auth/sign-up/email', { name: 'Designer', email: 'kit-update@test.dev', password: 'password12345' })
      await send('me/onboarding', { role: null, intent: null }, 'PUT')
      const kit = {
        name: 'Tidal Radio',
        visibility: 'personal',
        content: {
          logos: [],
          assets: [],
          guidelines: 'Keep contrast high.',
          variants: [],
          components: [],
          typography: [],
          spacing: [],
          colors: [
            { name: '--signal', value: '#f45026' },
            { name: '--paper', value: '#f4e8cc' },
          ],
        },
      }
      const { id, version } = await send('tondo/brands/save', kit)
      const base = { id, version }
      const { canvasId } = await send('tondo/brands/create', {
        name: 'July dates',
        application: { kit: base, mode: 'linked' },
      })
      await send('canvases/' + canvasId + '/tokens/--signal', { value: '#fb4176' }, 'PUT')
      await send('canvases/' + canvasId + '/frames', {
        name: 'July poster',
        width: 400,
        height: 580,
        html: '<html><body style="background:var(--paper);color:var(--signal)">Entry €15</body></html>',
      })
      kit.content.colors = [
        { name: '--signal', value: '#c5fb46' },
        { name: '--paper', value: '#d3e2ff' },
      ]
      await send('tondo/brands/save', { ...kit, base })
      return canvasId as string
    })
    const press = async (label: string) => page.locator('::-p-aria([name="' + label + '"][role="button"])').click()
    const preview = async (signal: string) => {
      await page.waitForFunction(
        (signal) => {
          const after = document.querySelector<HTMLIFrameElement>('iframe[title="With changes"]')
          return (
            after &&
            after.getBoundingClientRect().width > 60 &&
            after.srcdoc.includes('--signal:' + signal) &&
            after.srcdoc.includes('--paper:#d3e2ff')
          )
        },
        {},
        signal,
      )
      const frames = await page.$$eval('[data-slot=modal] iframe', (nodes) =>
        nodes.map((node) => {
          const frame = node as HTMLIFrameElement
          return {
            sandbox: frame.getAttribute('sandbox'),
            width: frame.getBoundingClientRect().width,
            price: frame.srcdoc.includes('Entry €15'),
          }
        }),
      )
      expect(frames).toHaveLength(2)
      for (const frame of frames) {
        expect(frame.sandbox).toBe('')
        expect(frame.price).toBe(true)
        expect(frame.width).toBeGreaterThan(60)
      }
    }
    const route = web.origin + '/brands?apply=' + canvasId
    await page.goto(route)
    await press('Review version 2')
    await preview('#fb4176')
    await page.setViewport({ width: 720, height: 360 })
    await page.waitForFunction(() => {
      const current = document.querySelector('[aria-label="--signal"]')?.getBoundingClientRect()
      const after = document.querySelector('iframe[title="With changes"]')?.getBoundingClientRect()
      return current && after && current.left > after.right && current.bottom < innerHeight && after.width > 60
    })
    await page.focus('[aria-label="--signal"] [role=radio]:first-child')
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector('[aria-label="--signal"] [role=radio]:last-child:focus')
    await page.keyboard.press('Space')
    await preview('#c5fb46')
    await page.waitForSelector('[data-slot=modal-actions] button:last-child:enabled')
    const path = '/api/canvases/' + canvasId
    const newer = await page.evaluate(
      async (path) =>
        (
          await fetch(path + '/tokens/--signal', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: '#ff9933' }),
          })
        ).ok,
      path,
    )
    expect(newer).toBe(true)
    await press('Apply version 2')
    await page.waitForSelector('[role=alert]')
    await page.setViewport({ width: 375, height: 720 })
    await press('Review again')
    await preview('#ff9933')
    expect(await page.$eval('[data-slot=modal]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await press('Apply version 2')
    await page.waitForFunction((id) => location.pathname === '/c/' + id, {}, canvasId)
    await page.goto(route)
    await page.waitForFunction(() => document.body.innerText.includes('Linked to Tidal Radio, version 2'))
    const saved = await page.evaluate(async (path) => (await (await fetch(path)).json()).frames[0].html, path)
    expect(saved).toContain('--signal:#ff9933')
    expect(saved).toContain('--paper:#d3e2ff')
    expect(saved).toContain('Entry €15')
  })
})
