import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser.ts'
import { freePort, startServer, type Server } from './harness.ts'

describe.skipIf(!findBrowserPath())('Brand kits at phone width', () => {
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
})
