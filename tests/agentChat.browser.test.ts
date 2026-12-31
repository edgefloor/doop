import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { draftsCardTitle } from '../src/lib/homePrompt'
import { findBrowserPath } from '../server/screenshot'
import type { AgentTask } from '../shared/types'
import { fixtureUrl, nextFrames, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage, prepareCanvasPage } from './canvasPageFixture'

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
  await page.evaluate((tasks) => {
    window.canvasPageHarness.setTasks(tasks)
    window.canvasPageHarness.setConnected(true)
  }, tasks)
  await page.waitForSelector(chat, { visible: true })
}

describe.skipIf(!findBrowserPath())('work in the Agents conversation', () => {
  const pages = pagePerTest()
  it('shows activity without guessing draft positions, then follows real frames across designs', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    const master = { ...frames[2]!, pageId: 'components' }
    const canvas = {
      pages: [
        { id: 'designs', name: 'Designs' },
        { id: 'components', name: 'Components' },
      ],
    }
    const show = (current: typeof frames) =>
      page.evaluate((current, canvas) => window.canvasPageHarness.seed(current, canvas), current, canvas)
    const second = { ...frames[1]!, x: 1200, width: 1080, height: 1350 }
    await openCanvasPage(page, [], '', canvas)
    const task = { ...card, agentName: 'Doop', claimedAt: Date.now(), status: draftsCardTitle('Design a timetable', 2) }
    const agent = { clientId: 'agent:Doop', name: 'Doop', color: '#004477', kind: 'agent' as const }
    const update = async (activeFrameId: string | null, status?: string) => {
      await page.evaluate((p) => window.canvasPageHarness.join(p), { ...agent, activeFrameId, status })
      await nextFrames(page)
    }
    const activity = () => page.$eval('[data-empty-page-activity]', (el) => el.textContent)
    const cursor = () => page.$eval('[data-agent-cursor]', (el) => (el as HTMLElement).style.translate)
    await seed(page, [task])
    await update(null, 'Reading the brief…')
    expect(await activity()).toBe('Reading the brief…')
    expect(await page.$$('[data-pending-frame], [data-agent-cursor]')).toHaveLength(0)
    expect(await page.$eval(chat, (el) => el.textContent)).toContain('Reading the brief…')
    await page.evaluate(
      (agent) =>
        window.canvasPageHarness.join({
          ...agent,
          status: 'Creating a screen…',
          upcomingFrames: [{ pageId: 'designs', x: 120, y: 120, width: 402, height: 874, label: 'Creating a screen…' }],
        }),
      agent,
    )
    await page.waitForSelector('[data-agent-drafts][aria-label="Creating a screen…"]')
    expect(await page.$('[data-empty-page-activity]')).toBeNull()
    await update(null, 'Reading the brief…')
    expect(await activity()).toBe('Reading the brief…')
    await show([master])
    await seed(page, [{ ...task, frameIds: ['Schedule'] }])
    await update('Schedule', 'Designing components…')
    expect(await activity()).toBe('Designing components…')
    expect(await page.$('[data-agent-cursor]')).toBeNull()
    await show([master, second])
    await seed(page, [{ ...task, frameIds: ['Schedule', 'Ticket'] }])
    await update('Ticket', 'Checking the design…')
    expect(await page.$$('[data-empty-page-activity], [data-pending-frame]')).toHaveLength(0)
    const first = await cursor()
    await show([master, second, frames[0]!])
    await seed(page, [{ ...task, frameIds: ['Schedule', 'Ticket', 'Poster'] }])
    await update('Poster', 'Checking the design…')
    expect(await cursor()).not.toBe(first)
    expect(await page.$('[data-empty-page-activity]')).toBeNull()
    await update(null)
    expect(await page.$('[data-agent-cursor]')).toBeNull()
  })

  it('keeps one canvas status from queue through claim and a follow-up without requiring presence', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await openCanvasPage(page, [])
    const queued = { ...card, pipeline: ['doop'] }
    const working = { ...queued, agentName: 'Doop', claimedAt: Date.now() }
    const center = '[data-empty-page-activity]'
    const status = () => page.$eval(center, (el) => el.textContent)
    await seed(page, [queued])
    await expect.poll(status).toBe('Waiting for an agent…')
    expect(await page.$$(center + ' canvas')).toHaveLength(1)
    expect(await page.$('[data-compact-activity]')).toBeNull()
    await seed(page, [working])
    await expect.poll(status).toBe('Working on it…')
    await page.waitForSelector('[data-chat-activity="working"] canvas')
    await seed(page, [{ ...queued, id: 'later', startedAt: 5 }, working])
    expect(await status()).toBe('Working on it…')
    const done = { ...working, endedAt: Date.now(), reply: 'Ready.' }
    await seed(page, [done])
    await page.waitForSelector(center, { hidden: true })
    const reply = {
      id: 'more',
      taskId: card.id,
      canvasId: 'c',
      agentName: 'Doop',
      from: 'Tester',
      text: 'Try another',
      at: 10,
      claimedBy: 'Doop',
      claimedByResident: true,
      deliveredAt: Date.now(),
      orbitActivity: [{ seq: 1, kind: 'status' as const, text: 'Checking the checkout…' }],
    }
    await page.evaluate((f) => window.canvasPageHarness.setFeedback([f]), reply)
    await page.waitForSelector(center + ' canvas')
    expect(await status()).toBe('Checking the checkout…')
    await page.evaluate(() => window.canvasPageHarness.setConnected(false))
    await expect.poll(status).toBe('Reconnecting to the canvas…')
    await page.evaluate(() => window.canvasPageHarness.setConnected(true))
    await expect.poll(status).toBe('Checking the checkout…')
    await page.evaluate((f) => window.canvasPageHarness.setFeedback([{ ...f, completedAt: Date.now() }]), reply)
    await page.waitForSelector(center, { hidden: true })
    expect(await page.$$('[data-chat-activity], [data-compact-activity]')).toHaveLength(0)
  })

  it('hands Orbit between phone chat and the existing design without covering the artwork', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [frames[0]!])
    await page.evaluate(
      (task) => {
        const h = window.canvasPageHarness
        h.setConnected(true)
        h.setTasks([task])
      },
      { ...card, agentName: 'Doop', claimedAt: Date.now(), scope: { frameId: 'Poster' } },
    )
    const compact = '[data-compact-activity="Doop"]'
    await page.waitForSelector(compact + ' canvas', { visible: true })
    expect(await page.$('[data-empty-page-activity]')).toBeNull()
    await page.click('button[aria-label^="Agents · 1 working"]')
    const mark = chat + ' [data-chat-activity="working"] canvas'
    await page.waitForSelector(mark, { visible: true })
    expect(await page.$(compact)).toBeNull()
    const art = () => page.$eval(mark, (c) => (c as HTMLCanvasElement).toDataURL())
    const before = await art()
    await expect.poll(art).not.toBe(before)
    await page.evaluate(() =>
      window.canvasPageHarness.join({
        kind: 'agent',
        name: 'Doop',
        clientId: 'agent:Doop',
        color: '#333',
        status: 'Updating “Poster”…',
      }),
    )
    await expect
      .poll(() => page.$eval(chat + ' [data-chat-activity]', (el) => el.textContent))
      .toContain('Updating “Poster”…')
    await page.click('[aria-label="Close panel"]')
    await page.waitForSelector(compact + ' canvas', { visible: true })
    expect(await page.$eval(compact, (el) => el.textContent)).toContain('Updating “Poster”…')
    await page.evaluate(
      (task) => {
        window.canvasPageHarness.leave('agent:Doop')
        window.canvasPageHarness.setTasks([task])
      },
      { ...card, failedAt: Date.now() },
    )
    await page.waitForSelector(compact, { hidden: true })
  })

  it('keeps the Orbit mark centered, click-through and still under reduced motion on phones', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.waitForFunction(() => !!window.canvasPageHarness && !!document.querySelector('.stage'))
    await page.evaluate(() => window.canvasPageHarness.seed([]))
    const task = { ...card, agentName: 'Doop', orbitAttempt: 'live', status: 'What does this project contain?' }
    await page.evaluate((task) => {
      window.canvasPageHarness.setConnected(true)
      window.canvasPageHarness.setTasks([task])
      window.canvasPageHarness.join({
        clientId: 'agent:Doop',
        name: 'Doop',
        color: '#C77800',
        kind: 'agent',
        status: 'Reading the guidelines…',
      })
    }, task)
    const mark = '[data-empty-page-activity] canvas'
    await page.waitForSelector(mark, { visible: true })
    const image = () => page.$eval(mark, (el) => (el as HTMLCanvasElement).toDataURL())
    const still = await image()
    await page.evaluate(() => window.canvasPageHarness.pan(300))
    await nextFrames(page)
    const state = await page.$eval(mark, (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      if (!(el instanceof HTMLCanvasElement)) throw new Error('Missing Orbit artwork')
      const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
      const cx = x + width / 2
      return {
        cx,
        density: el.width / width,
        hasInk: pixels.some((channel, index) => index % 4 === 3 && channel === 255),
        smooth: pixels.some((channel, index) => index % 4 === 3 && channel > 0 && channel < 255),
        hit: document.elementFromPoint(cx, y + height / 2)?.closest('[data-empty-page-activity]') != null,
        count: document.body.innerText.split('Reading the guidelines…').length - 1,
      }
    })
    expect(state).toEqual({ cx: 195, density: 2, hasInk: true, smooth: true, hit: false, count: 1 })
    expect(await page.$$('[data-pending-frame], [data-agent-cursor]')).toHaveLength(0)
    expect(await image()).toBe(still)
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }])
    await expect.poll(image).not.toBe(still)
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await nextFrames(page)
    const paused = await image()
    expect(paused).not.toBe(still)
    await nextFrames(page)
    expect(await image()).toBe(paused)
    await page.evaluate(() => window.canvasPageHarness.setTasks([]))
    await page.waitForSelector('[data-empty-page-activity]', { hidden: true })
  })

  it('shows activity only on the empty page the prompt came from', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await openCanvasPage(page, [], '?page=posters', {
      pages: [
        { id: 'one', name: 'One' },
        { id: 'posters', name: 'Posters' },
      ],
    })
    const task = { ...card, agentName: 'Doop', status: draftsCardTitle('Timetable', 2) }
    await seed(page, [{ ...task, context: { viewingPageId: 'posters' } }])
    await page.evaluate(() =>
      window.canvasPageHarness.join({
        clientId: 'agent:Doop',
        name: 'Doop',
        color: '#333',
        kind: 'agent',
        status: 'Preparing',
      }),
    )
    const count = () => page.$$eval('[data-empty-page-activity]', (els) => els.length)
    await expect.poll(count).toBe(1)
    await seed(page, [{ ...task, context: { viewingPageId: 'one' } }])
    await expect.poll(count).toBe(0)
  })

  it('replays a recent activity window on reconnect and updates commentary in place', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const working = { ...card, agentName: 'Doop', claimedAt: Date.now(), orbitAttempt: 'live-attempt' }
    const reconnect = (text: string) =>
      seed(page, [
        {
          ...working,
          orbitActivity: [
            { seq: 8, kind: 'status', text: 'Working with files…' },
            { seq: 9, kind: 'commentary', text },
            { seq: 10, kind: 'status', text: 'Inspecting in Chromium…' },
          ],
        },
      ])
    await reconnect('Checking')
    await reconnect('Checking the narrow layout.')
    const content = () => page.$eval(chat, (el) => (el as HTMLElement).innerText)
    expect((await content()).match(/Checking/g)).toHaveLength(1)
    expect(await content()).toContain('Inspecting in Chromium')
    await page.click(chat + ' button::-p-text(Recent activity)')
    await expect.poll(content).toContain('Working with files')
    await reconnect('Checking the narrow layout.')
    expect((await content()).match(/Working with files/g)).toHaveLength(1)
    await page.click(chat + ' button::-p-text(Recent activity)')
    await seed(page, [
      {
        ...working,
        orbitActivity: [
          { seq: 9, kind: 'commentary', text: 'Checking the narrow layout.', previous: true },
          { seq: 11, kind: 'status', text: 'Adjusting to your message…' },
        ],
      },
    ])
    await expect.poll(content).toContain('Adjusting to your message')
    expect(await content()).not.toContain('Checking the narrow layout.')
  })

  it('shows recent script operations without opening history or inventing a pending frame', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    await openCanvasPage(page, frames)
    await seed(page, [
      {
        id: 'goal',
        agentName: 'Doop',
        status: 'Refining typography across the series',
        color: '#333',
        startedAt: 2,
        runStartedAt: 1,
      },
      {
        ...card,
        agentName: 'Doop',
        claimedAt: Date.now(),
        orbitAttempt: 'live',
        orbitActivity: [
          { seq: 1, kind: 'commentary', text: 'I’ll refine the type.' },
          { seq: 2, kind: 'status', text: 'Reading “Ticket”…', frameId: 'Ticket' },
          { seq: 3, kind: 'status', text: 'Checking “Poster”…' },
          { seq: 4, kind: 'status', text: 'Writing a script…' },
        ],
      },
    ])
    await page.evaluate(() =>
      window.canvasPageHarness.join({
        clientId: 'agent:Doop',
        name: 'Doop',
        color: '#333',
        kind: 'agent',
        status: 'Writing a script · 4 KB',
        activeFrameId: null,
      }),
    )
    const content = () => page.$eval(chat, (el) => (el as HTMLElement).innerText)
    await expect.poll(content).toContain('4 KB')
    expect(await content()).toContain('Refining typography across the series')
    await page.waitForSelector('[data-agent-time]', { visible: true })
    await page.evaluate(() => window.canvasPageHarness.setConnected(false))
    await expect.poll(content).toContain('Reconnecting to the canvas')
    expect(await page.$('[data-agent-time]')).toBeNull()
    await page.evaluate(() => window.canvasPageHarness.setConnected(true))
    await expect.poll(content).toContain('Writing a script…')
    expect(await content()).toContain('Reading “Ticket”')
    expect(await content()).toContain('Checking “Poster”')
    await page.evaluate(() =>
      window.canvasPageHarness.join({
        clientId: 'agent:Doop',
        name: 'Doop',
        color: '#333',
        kind: 'agent',
        activeFrameId: null,
      }),
    )
    await expect.poll(content).toContain('Working on it')
    expect(await content()).toContain('Checking “Poster”')
    expect(await page.$$('[data-empty-page-activity], [data-pending-frame], [data-agent-cursor]')).toHaveLength(0)
    await page.click(chat + ' button::-p-text(Reading “Ticket”)')
    await expect.poll(() => page.evaluate(() => window.canvasPageHarness.selectedIds()[0])).toBe('Ticket')
  })

  it('directs a live attempt without queuing a new prompt or feedback', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const working = { ...card, agentName: 'Doop', claimedAt: Date.now(), orbitAttempt: 'live-attempt' }
    await seed(page, [working])
    const steer = chat + ' button::-p-text(Steer)'
    await page.waitForSelector(steer)
    await page.click(steer)
    const field = 'textarea[aria-label="Steer"]'
    await page.waitForSelector(field)
    await page.type(field, 'Keep the first frame')
    const sent = page.waitForRequest(
      (req) => req.url().endsWith('/orbit/live-attempt/steer') && req.method() === 'POST',
    )
    await page.keyboard.press('Enter')
    expect(JSON.parse((await sent).postData()!)).toMatchObject({
      text: 'Keep the first frame',
      requestId: expect.any(String),
    })
    await seed(page, [{ ...working, endedAt: Date.now(), guidance: [{ id: 'one', text: 'Keep the first frame' }] }])
    expect(await page.$eval(chat, (el) => el.textContent)).toContain('Keep the first frame')
    expect(await page.$(steer)).toBeNull()
  })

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

  it('counts an agent with both a prompt and a status once in the panel and rail', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 800 })
    await openCanvasPage(page, frames)
    const working = { ...card, agentName: 'Claude', agentKey: 'one' }
    const status = { ...working, id: 'step', queuedBy: undefined, status: 'Checking' }
    await seed(page, [working, status])
    expect(await page.$eval('[data-slot="panel-icon-tab"][data-state="active"] em', (el) => el.textContent)).toBe('1')
    await page.click('[aria-label="Close panel"]')
    await page.waitForSelector('button[aria-label^="Agents · 1 working"]')
    await page.evaluate(
      (tasks) => window.canvasPageHarness.setTasks(tasks),
      [working, status, { ...status, id: 'other', agentKey: 'two' }],
    )
    await page.waitForSelector('button[aria-label^="Agents · 2 working"]')
  })

  it('compares one Orbit edit and never adopts a collaborator’s revision for restore', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    const ticket = { ...frames[1]!, updatedAt: 30, html: '<b>New fare</b>' }
    await openCanvasPage(page, [frames[0]!, ticket, frames[2]!])
    const restores = await page.evaluateHandle((frame) => {
      const fetch = window.fetch
      const writes: unknown[] = []
      const base = '/api/frames/Ticket/versions/before'
      window.fetch = async (input, init) => {
        if (String(input) === base)
          return Response.json({
            id: 'before',
            frameId: frame.id,
            savedBy: 'Mira',
            savedAt: 5,
            width: 300,
            height: 200,
            html: '<b>Old fare</b>',
          })
        if (String(input) === base + '/restore') {
          writes.push(JSON.parse(String(init?.body)))
          return Response.json({ frame: { ...frame, updatedAt: 40, html: '<b>Peer edit</b>' } }, { status: 409 })
        }
        return fetch(input, init)
      }
      return writes
    }, ticket)
    await seed(page, [
      {
        ...card,
        agentName: 'Doop',
        endedAt: 40,
        scope: { frameId: 'Schedule' },
        orbitActivity: [
          {
            seq: 1,
            kind: 'changes',
            text: '',
            review: {
              id: 'attempt',
              at: 10,
              frames: [
                { frameId: 'Poster', kind: 'created', updatedAt: 20 },
                { frameId: 'Ticket', kind: 'changed', beforeId: 'before', updatedAt: 30 },
              ],
            },
          },
        ],
      },
    ])
    const changes = chat + ' section[aria-label="Frame changes"]'
    const text = await page.$eval(changes, (el) => el.textContent)
    expect(text).toContain('CreatedPoster')
    expect(text).toContain('ChangedTicket')
    expect(text).not.toContain('Schedule')
    expect(await page.$eval(chat + ' [aria-label="Related frames"]', (el) => el.textContent)).toBe(
      'Related framesSchedule',
    )
    expect(await page.$$(changes + ' [aria-label^="Compare"]')).toHaveLength(1)
    await page.click(changes + ' [aria-label^="Compare"]')
    const before = '[role="dialog"] iframe[title="Before this attempt"]'
    const current = '[role="dialog"] iframe[title="Current"]'
    await page.waitForSelector(before)
    expect(await page.$eval(before, (el) => el.getAttribute('srcdoc'))).toContain('Old fare')
    expect(await page.$eval(current, (el) => el.getAttribute('srcdoc'))).toContain('New fare')
    const restore = '::-p-aria(Restore…[role="button"])'
    await page.locator(restore).click()
    await page.locator('::-p-aria(Restore this version[role="button"])').click()
    await expect.poll(() => restores.jsonValue()).toMatchObject([{ expectedUpdatedAt: 30, orbitReviewId: 'attempt' }])
    await expect.poll(() => page.$eval(current, (el) => el.getAttribute('srcdoc'))).toContain('Peer edit')
    await page.waitForSelector('[role="alertdialog"]', { hidden: true })
    await expect.poll(() => page.$eval(restore, (el) => el.matches(':disabled'))).toBe(true)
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
