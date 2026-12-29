import { symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { Client, startServer, type Server } from './harness'
import { findBrowserPath } from '../server/screenshot'
import { browserRig, pagePerTest } from './browser'

async function signIn(page: Page, account: Client, origin: string) {
  await account.put('/api/me/onboarding', { role: null, intent: null })
  await page
    .browserContext()
    .setCookie(
      ...[...account.cookies].map(([name, value]) => ({ name, value, domain: new URL(origin).hostname, path: '/' })),
    )
}

describe.skipIf(!findBrowserPath())('review across pages', () => {
  const editors = pagePerTest()
  const reviewers = pagePerTest()
  let server: Server
  beforeAll(async () => {
    server = await startServer({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'only-used-for-this-isolated-browser-test',
    })
    symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'junction')
  }, 60_000)
  afterAll(() => server?.stop())

  it('finds an earlier reply on another page without losing the reading position', async () => {
    const owner = await new Client(server).signUp('design@review.test', 'Mira Chen')
    const reviewer = await new Client(server).signUp('review@review.test', 'Sam Lee')
    const canvas = await (await owner.post('/api/canvases', { name: 'Northline · Booking' })).json()
    const base = `/api/canvases/${canvas.id}`
    const url = `${server.base}/c/${canvas.id}`
    const first = { ...canvas.pages[0], name: 'Explore' }
    const second = { id: 'checkout', name: 'Checkout' }
    expect((await owner.put(base + '/pages', { pages: [first, second], expectedPages: canvas.pages })).ok).toBe(true)
    await owner.patch(base, { linkAccess: 'comment' })
    const frame = async (pageId: string, name: string, heading: string) =>
      (
        await owner.post(base + '/frames', {
          pageId,
          name,
          width: 480,
          height: 480,
          x: 1000,
          y: 500,
          html: `<body><h1>${heading}</h1><p>Oslo → Bergen</p><p>2 adults</p><button>Continue</button></body>`,
        })
      ).json()
    await frame(first.id, 'Trip details', 'Your journey')
    const fare = await frame(second.id, 'Order summary', 'Confirm your trip')
    const root = await (
      await owner.post(`/api/frames/${fare.id}/comments`, {
        selector: 'body',
        snippet: '',
        text: 'Should this show the total for both passengers?',
        x: 330,
        y: 260,
      })
    ).json()
    const replies = `/api/comments/${root.id}/replies`
    const match = 'Include the refundable fare in the breakdown.'
    await reviewer.post(replies, { text: match })
    for (const text of [
      'Good call, I’ll check the fare rules.',
      'The upgrade is available until departure.',
      'What happens when a child is travelling?',
      'It applies to all tickets in the order.',
      'I’ll update the receipt too.',
      'Can we share this with support?',
      'Yes, the copy is ready.',
    ])
      await owner.post(replies, { text })
    await owner.post(base + '/comments', {
      pageId: first.id,
      x: 1030,
      y: 670,
      text: 'Bring the platform number closer to departure time.',
    })
    await reviewer.post(base + '/comments', {
      pageId: second.id,
      x: 3500,
      y: 800,
      text: 'Keep the cancellation policy next to the fare.',
    })

    const editor = await editors.open()
    const reader = await reviewers.open()
    await signIn(editor, owner, server.base)
    await signIn(reader, reviewer, server.base)
    await reader.setViewport({ width: 1440, height: 900 })
    await editor.goto(url)
    await reader.goto(url)
    await reader.waitForSelector('[data-comment-pin]')
    await reader.waitForSelector('button[title*="Mira"]')
    const search = 'input[aria-label="Search comments"]'
    const row = '[data-slot="panel-body"] button[aria-label*="Should this show"]'
    const thread = '[data-comment-popover]'
    const latest = thread + ' button[aria-label="Latest reply"]'
    // The card may flip above the pin, changing the height of the list during the flight.
    const settled = () =>
      reader.waitForFunction(async () => {
        const world = document.querySelector<HTMLElement>('.world')!
        const start = world.style.transform
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return (
          start === world.style.transform && !document.querySelector('[data-comment-popover]')?.getAnimations().length
        )
      })
    await reader.waitForSelector(search)
    await reader.locator('button::-p-text(All pages)').click()
    await reader.locator('[role="menuitemradio"]::-p-text(This page)').click()
    await reader.waitForSelector(row, { hidden: true })
    await reader.locator('button::-p-text(This page)').click()
    await reader.locator('[role="menuitemradio"]::-p-text(All pages)').click()
    await reader.waitForSelector(row)
    await reader.click('button[title*="Follow Mira"]')
    await reader.waitForSelector('button[title*="Stop following Mira"]')
    await reader.type(search, 'refundable')
    expect(await reader.$('[data-slot="panel-body"] button[aria-label*="platform"]')).toBeNull()
    expect(await reader.$eval(row, (el) => el.getAttribute('aria-label'))).toContain(match)
    expect(new URL(reader.url()).searchParams.get('page')).not.toBe(second.id)
    await reader.click(row)
    await reader.waitForSelector(latest, { visible: true })
    await settled()
    expect(new URL(reader.url()).searchParams.get('page')).toBe(second.id)
    expect(await reader.$('button[title*="Stop following Mira"]')).toBeNull()
    const position = (messageText = match) =>
      reader.$eval(
        thread,
        (el, text) => {
          const message = [...el.querySelectorAll('div')].find((div) => div.textContent?.startsWith(text))!
          const list = message.parentElement!.parentElement!
          const box = message.getBoundingClientRect()
          const bounds = list.getBoundingClientRect()
          // Scrolling rounds to CSS pixels while the card can have fractional bounds.
          return { clipped: Math.max(0, bounds.top - box.top, box.bottom - bounds.bottom), top: list.scrollTop }
        },
        messageText,
      )
    const before = await position()
    expect(before.clipped).toBeLessThan(1)
    const update = 'I’ve added a link to the new fare rules.'
    const lastReply = await (await owner.post(replies, { text: update })).json()
    await reader.waitForFunction(
      (text) => document.querySelector('[data-comment-popover]')?.textContent?.includes(text),
      {},
      update,
    )
    expect(await position()).toEqual(before)
    await reader.click(latest)
    await reader.waitForSelector(latest, { hidden: true })
    expect((await position()).top).toBeGreaterThan(before.top)
    const expanded = update + ' The first departure on Friday is now direct. Please check the morning schedule as well.'
    expect((await owner.patch('/api/comments/' + lastReply.id, { text: expanded })).ok).toBe(true)
    await reader.waitForFunction(
      (text) => document.querySelector('[data-comment-popover]')?.textContent?.includes(text),
      {},
      expanded,
    )
    await settled()
    expect((await position(expanded)).clipped).toBeLessThan(1)
    await reader.browserContext().overridePermissions(server.base, ['clipboard-read', 'clipboard-sanitized-write'])
    await reader.click(thread + ' button[aria-label="Copy link to comment"]')
    await reader.waitForSelector('::-p-text(Comment link copied)')
    const link = await reader.evaluate(() => navigator.clipboard.readText())
    expect(new URL(link).searchParams.get('comment')).toBe(root.id)
    expect((await owner.patch('/api/frames/' + fare.id, { hidden: true })).ok).toBe(true)
    await editor.goto(link)
    await editor.waitForSelector(thread + ' textarea')
    expect(await editor.$eval(thread, (el) => el.textContent)).toContain(update)
    await reader.setViewport({ width: 375, height: 667, isMobile: true, hasTouch: true })
    await reader.goto(url + '?page=' + first.id)
    const comments = 'button[aria-label="Comments · 3 open"]'
    await reader.waitForSelector(comments, { visible: true })
    await reader.tap(comments)
    await reader.waitForSelector(search, { visible: true })
    await reader.locator(search).click()
    await reader.type(search, 'refundable')
    await reader.tap(row)
    await reader.waitForSelector(latest, { visible: true })
    await settled()
    expect((await position()).clipped).toBeLessThan(1)
    await reader.tap(comments)
    await reader.waitForSelector(search, { visible: true })
    expect(await reader.$eval(search, (el) => (el as HTMLInputElement).value)).toBe('refundable')
    await owner.patch(base, { linkAccess: 'view' })
    await reader.waitForSelector('[data-slot="panel-body"] textarea', { hidden: true })
    expect((await reviewer.post(replies, { text: 'This write should be blocked.' })).status).toBe(403)
    await owner.post('/api/comments/' + root.id + '/resolve', {})
    await reader.goto(link)
    await reader.waitForSelector(thread + ' [role="status"]')
    expect(await reader.$(thread + ' textarea')).toBeNull()
    await settled()
    expect((await position(expanded)).clipped).toBeLessThan(1)
    expect(await reader.$(latest)).toBeNull()
  }, 60_000)
})
