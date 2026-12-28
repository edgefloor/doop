import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import type { AgentTask } from '../shared/types'
import { nextFrames, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const chat = 'section[aria-label="Chat with the agents"]'
const recent = 'section[aria-label="Recent tasks"]'
const frames = ['Poster', 'Ticket', 'Schedule'].map((name, i) =>
  canvasFrame({ id: name, name, x: i * 360, y: 0, width: 300, height: 200 }),
)
const card: AgentTask = {
  id: 'rail',
  agentName: '',
  queuedBy: 'Tester',
  queuedByUserId: 'u',
  status: 'Make the boarding time easier to read',
  startedAt: 1,
  color: '#333',
}

async function seed(page: Page, tasks: AgentTask[]) {
  await page.evaluate((tasks) => window.canvasPageHarness.setTasks(tasks), tasks)
  await page.waitForSelector(chat, { visible: true })
}

describe.skipIf(!findBrowserPath())('work in the Agents conversation', () => {
  const pages = pagePerTest()
  it('keeps Stop and Retry on the original turn even before an agent claims it', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    await seed(page, [card])
    expect(await page.$(recent)).toBeNull()
    const stop = chat + ' button::-p-text(Stop)'
    await page.focus(stop)
    const stopping = page.waitForRequest((req) => req.url().endsWith('/cards/rail/stop') && req.method() === 'POST')
    await page.keyboard.press('Enter')
    await stopping
    await seed(page, [{ ...card, failedAt: 3, failureReason: 'Stopped by Tester.', reply: 'Older result.' }])
    const retry = chat + ' button:enabled::-p-text(Retry)'
    await page.waitForSelector(retry)
    const text = () => page.$eval(chat, (el) => (el as HTMLElement).innerText)
    expect(await text()).toContain('Stopped by Tester.')
    expect(await text()).not.toContain('Older result.')
    await page.click(chat + ' button::-p-text(Saved reply)')
    expect(await text()).toContain('earlier attempt')
    expect(await text()).toContain('Older result.')
    // Reach Retry with the keyboard. Space after a pointer click pans the stage.
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    expect(await page.$eval(retry, (el) => el === document.activeElement)).toBe(true)
    const retrying = page.waitForRequest((req) => req.url().endsWith('/cards/rail/retry') && req.method() === 'POST')
    await page.keyboard.press('Space')
    expect((await retrying).postData()).toContain('requestId')
    await seed(page, [{ ...card, agentName: 'Doop', claimedAt: Date.now(), reply: 'Older result.' }])
    expect(await text()).not.toContain('Older result.')
    expect(await text()).toContain('Working on it')
  })

  it('keeps announcements separate and links surviving frames once, most recent first', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const working = {
      ...card,
      agentName: 'Doop',
      scope: { frameId: 'Schedule' },
      frameIds: ['Poster', 'Ticket', 'gone'],
    }
    const status = { id: 'step', agentName: 'Doop', startedAt: 2, color: card.color, status: 'Setting the fare' }
    await seed(page, [working, status])
    expect(await page.$eval(recent, (el) => el.textContent)).not.toContain(card.status)
    expect(await page.$eval(recent, (el) => el.textContent)).toContain(status.status)
    const links = chat + ' button[aria-label^="Go to"]'
    const names = () => page.$$eval(links, (buttons) => buttons.map((el) => el.textContent))
    expect(await names()).toEqual(['Ticket', 'Poster'])
    await page.click(chat + ' button::-p-text(Show all)')
    expect(await names()).toEqual(['Ticket', 'Poster', 'Schedule'])
    await page.focus(links)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-row-key="Ticket"][aria-selected="true"]')
    await seed(page, [{ ...working, endedAt: 4, reply: 'Updated the ticket.', scope: { frameId: 'Ticket' } }])
    expect(await names()).toEqual(['Ticket', 'Poster'])
    await page.evaluate(() => window.canvasPageHarness.patchFrame('Ticket', { name: 'Boarding pass' }))
    await expect.poll(names).toEqual(['Boarding pass', 'Poster'])
  })

  it('follows new work while at the end but keeps a reader at the start of a long saved reply', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const history = Array.from({ length: 10 }, (_, i) => ({ ...card, id: String(i), startedAt: i + 1, endedAt: i + 2 }))
    const failed = { ...card, startedAt: 20, failedAt: 21, reply: 'Saved message. '.repeat(140) }
    const position = () =>
      page.$eval(chat, (el) => ({ top: el.scrollTop, end: el.scrollHeight - el.scrollTop - el.clientHeight }))
    await seed(page, history)
    await nextFrames(page)
    await seed(page, [...history, failed])
    await nextFrames(page)
    const before = await position()
    expect(before.top).toBeGreaterThan(0)
    expect(before.end).toBeLessThan(2)
    await page.click(chat + ' button::-p-text(Saved reply)')
    await nextFrames(page)
    expect((await position()).end).toBeGreaterThan(100)
    await page.$eval(chat, (el) => (el.scrollTop = 90))
    await nextFrames(page)
    await seed(page, [...history, failed, { ...card, id: 'later', startedAt: 22 }])
    await nextFrames(page)
    expect((await position()).top).toBe(90)
  })

  it('only toasts a fresh failure when its reason is out of sight, even on a second attempt', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const working = { ...card, agentName: 'Doop' }
    await seed(page, [working])
    const failure = { ...working, failedAt: Date.now(), failureReason: 'Interrupted.' }
    await seed(page, [failure])
    await nextFrames(page)
    expect(await page.$('[data-slot="toast"]')).toBeNull()
    await page.click('[aria-label="Close panel"]')
    await page.waitForSelector(chat, { hidden: true })
    await page.evaluate((task) => window.canvasPageHarness.setTasks([task]), working)
    await page.evaluate((task) => window.canvasPageHarness.setTasks([task]), {
      ...failure,
      failedAt: failure.failedAt + 1,
      failureReason: 'Connection lost.',
    })
    await page.waitForSelector('[data-slot="toast"]::-p-text(Connection lost.)')
  })

  it('keeps recovery reachable on a phone and closes the sheet to reveal the frame', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 360, height: 740, hasTouch: true, isMobile: true })
    await openCanvasPage(page, frames)
    await page.tap('button[aria-label^="Agents"]')
    await seed(page, [{ ...card, agentName: 'Doop', failedAt: 5, failureReason: 'Interrupted.', frameIds: ['Ticket'] }])
    const retry = chat + ' button::-p-text(Retry)'
    await page.waitForSelector(retry, { visible: true })
    expect(await page.$eval(retry, (el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(36)
    expect(await page.$eval(chat, (el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.$eval('[data-slot="sheet-content"]', async (sheet) => {
      await Promise.all(sheet.getAnimations().map((animation) => animation.finished))
    })
    await page.tap(chat + ' button[aria-label^="Go to"]')
    await page.waitForSelector(chat, { hidden: true })
  })
})
