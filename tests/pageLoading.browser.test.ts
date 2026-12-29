import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage } from './canvasPageFixture'
import type { ClientMessage, Frame, ServerMessage, WireCanvas, WireFrame } from '../shared/types'

declare global {
  interface Window {
    room: { drop: () => void; sent: ClientMessage[]; deliver: (message: ServerMessage) => void }
    openPage: (pageId: string) => void
    flyTo: (frameId: string) => void
    camera: () => { x: number; y: number; zoom: number }
    loadingState: () => {
      connected: boolean
      activePageId: string
      stalePages: string[]
      selectedId: string | null
      selectedElement: { frameId: string; selector: string } | null
      frames: Record<string, string>
    }
  }
}

/* The editor holds one page's frame HTML at a time from the room: `init`
   carries the opening page's, a page opened later is asked for with
   `page:load` and shown once `page:frames` brings it, never from a blank or
   stale copy. The room is played by the test (tests/fixtures/pageLoading.html). */

const frame = (id: string, pageId: string, html: string): Frame => ({
  id,
  canvasId: 'c',
  pageId,
  name: id,
  x: 0,
  y: 0,
  width: 200,
  height: 200,
  html,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'User',
})

const home = frame('home', 'first', '<h1>Home</h1>')
const target = frame('target', 'second', '<h1 id="one" data-tondo-id="one000">One</h1>')

/** The canvas as the room's init sends it: HTML only on `loaded` pages. */
function wireCanvas(loaded: string[], all: Frame[] = [home, target]): WireCanvas {
  const frames: WireFrame[] = all.map(({ html, ...meta }) => (loaded.includes(meta.pageId!) ? { ...meta, html } : meta))
  return {
    id: 'c',
    name: 'Design',
    pages: [
      { id: 'first', name: 'Main' },
      { id: 'second', name: 'Exploration' },
    ],
    frames,
    createdAt: 0,
    updatedAt: 0,
    role: 'edit',
  }
}

describe.skipIf(!findBrowserPath())('pages loaded from the room', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1200, height: 800 })
  })

  async function joinRoom(query: string) {
    await page.goto(fixtureUrl(`pageLoading.html${query}`))
    await page.waitForFunction(() => window.room?.sent.some((message) => message.type === 'join'))
    return page.evaluate(() => window.room.sent.find((message) => message.type === 'join'))
  }

  async function deliverCanvas(loaded: string[], frames?: Frame[]) {
    await page.evaluate(
      (canvas, loadedPageIds) =>
        window.room.deliver({
          type: 'init',
          canvas,
          loadedPageIds,
          presences: [],
          activity: [],
          tasks: [],
          feedback: [],
          comments: [],
          decisions: [],
          proposals: [],
          selfColor: '#000',
          serverBuild: 'dev',
        }),
      wireCanvas(loaded, frames),
      loaded,
    )
  }

  async function open(query: string, loaded: string[], frames?: Frame[]) {
    const join = await joinRoom(query)
    await deliverCanvas(loaded, frames)
    return join
  }

  const pageLoads = () =>
    page.evaluate(() => window.room.sent.flatMap((message) => (message.type === 'page:load' ? [message.pageId] : [])))

  async function deliverPage(pageId: string, frames: Frame[]) {
    await page.evaluate(
      (pageId, frames) => window.room.deliver({ type: 'page:frames', pageId, frames }),
      pageId,
      frames,
    )
  }

  it('announces an unchanged selection and viewport after the room accepts a reconnect', async () => {
    await open('?frame=home', ['first'])
    await page.waitForFunction(() => window.loadingState().selectedId === 'home')
    await page.evaluate(() => {
      window.room.sent.length = 0
      window.room.drop()
    })
    await page.waitForFunction(() => window.room.sent.some((m) => m.type === 'join'))
    expect(await page.evaluate(() => window.loadingState().connected)).toBe(false)
    await page.evaluate(() => {
      window.room.sent.length = 0
    })
    await deliverCanvas(['first'])
    await page.waitForFunction(() => window.room.sent.some((m) => m.type === 'viewport'))
    expect(await page.evaluate(() => window.room.sent)).toContainEqual({ type: 'editing', frameId: 'home' })
  })

  it('follows rendered changes inside a streaming frame without a status or a pointer packet', async () => {
    await open('', ['first'])
    const agent = { name: 'Claude', kind: 'agent', color: '#765', agentKey: 'mcp:test' } as const
    const clientId = 'agent:mcp:test'
    await page.evaluate(
      (agent, clientId) => {
        window.room.deliver({ type: 'presence:join', presence: { ...agent, clientId } })
        window.room.deliver({ type: 'frame:streaming', frameId: 'home', active: true, actor: agent })
      },
      agent,
      clientId,
    )
    const cursor = '[data-agent-cursor="agent:mcp:test"]'
    const marker = () => page.$eval(cursor, (el) => (el as HTMLElement).style.translate)
    const post = (top: number) =>
      page.evaluate(
        (frame, actor, top) => {
          const html = `<body style="margin:0"><div style="position:absolute;width:60px;height:40px;left:20px;top:${top}px">New</div></body>`
          window.room.deliver({ type: 'frame:updated', frame: { ...frame, html }, actor })
        },
        home,
        agent,
        top,
      )
    await page.waitForSelector(cursor)
    await post(20)
    await expect.poll(marker).toBe('36px 36px')
    await post(100)
    await expect.poll(marker).toBe('36px 116px')
    await page.evaluate((clientId) => window.room.deliver({ type: 'cursor', clientId, x: 12, y: 15 }), clientId)
    await expect.poll(marker).toBe('12px 15px')
    expect(await page.$$(cursor)).toHaveLength(1)
    await page.evaluate((clientId) => window.room.deliver({ type: 'presence:leave', clientId }), clientId)
    await page.waitForSelector(cursor, { hidden: true })
  })

  it('reopens a phone canvas mid-stream and renders the latest draft when selected', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore
    })
    const actor = { name: 'Orbit', color: '#308', kind: 'agent' } as const
    const photo = '<img width="512" height="384" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">'
    const site = { ...home, width: 1440, height: 6000, html: photo.repeat(14) }
    const ads = Array.from({ length: 4 }, (_, i) => ({
      ...frame('ad' + i, 'first', '<body>' + photo.repeat(6) + '<output>draft</output></body>'),
      x: 1500 + i * 1100,
      width: 1080,
      height: 1350,
    }))
    await open('', ['first'], [site])
    await page.waitForSelector('[data-frame-preview="home"]')
    await page.evaluate(
      (ads, actor) => {
        for (const ad of ads) {
          window.room.deliver({ type: 'frame:created', frame: ad, actor })
          window.room.deliver({ type: 'frame:streaming', frameId: ad.id, active: true, actor })
        }
      },
      ads,
      actor,
    )
    // The camera is still fitted to the import. Only its nearest neighbour intersects.
    await page.waitForSelector('iframe[title="ad0"]')
    expect(await page.$$('iframe')).toHaveLength(1)
    await joinRoom('')
    await page.evaluate(
      (canvas, actor) => {
        window.room.deliver({
          type: 'init',
          canvas,
          loadedPageIds: ['first'],
          streams: Object.fromEntries(canvas.frames.slice(1).map((f) => [f.id, actor])),
          presences: [],
          activity: [],
          tasks: [],
          feedback: [],
          comments: [],
          decisions: [],
          proposals: [],
          selfColor: '#000',
          serverBuild: 'dev',
        })
      },
      wireCanvas(['first'], [site, ...ads]),
      actor,
    )
    await page.waitForSelector('iframe')
    expect(await page.$$('iframe')).toHaveLength(1)
    expect(await page.$('iframe[title="home"]')).toBeNull()
    expect(await page.$$('[data-frame-preview^="ad"]')).toHaveLength(3)
    expect(await page.$eval('[data-frame-title]', (title) => title.getAnimations({ subtree: true }).length)).toBe(0)
    const id = await page.$eval('[data-frame-preview^="ad"]', (el) => el.getAttribute('data-frame-preview')!)
    const ad = ads.find((f) => f.id === id)!
    const state = await page.evaluate(
      (ad, actor) => {
        for (let i = 1; i <= 30; i++)
          window.room.deliver({
            type: 'frame:updated',
            frame: { ...ad, html: ad.html.replace('draft', 'v' + i), updatedAt: i },
            actor,
          })
        const before = window.loadingState().frames[ad.id]
        window.room.deliver({ type: 'frame:streaming', frameId: ad.id, active: false, actor })
        return [before, window.loadingState().frames[ad.id]]
      },
      ad,
      actor,
    )
    expect(state).toEqual([ad.html, ad.html.replace('draft', 'v30')])
    await page.evaluate((id) => document.querySelector<HTMLElement>('[data-frame-preview="' + id + '"]')!.click(), id)
    const iframe = await page.waitForSelector('iframe[title="' + id + '"]')
    const child = await iframe!.contentFrame()
    await child!.waitForFunction(
      () =>
        document.querySelector('output')?.textContent === 'v30' && document.querySelectorAll('img[src]').length === 6,
    )
    expect(await page.$$('iframe')).toHaveLength(1)
  })

  it('recovers a discarded mobile tab without booting documents and keeps receiving room edits', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    await joinRoom('')
    // Simulate the marker surviving a WebContent kill without pagehide.
    await page.evaluate(() => sessionStorage.setItem('tondo:mobile-active-canvas', 'c'))
    await open('', ['first'], [home])
    await page.waitForSelector('[data-frame-preview="home"]')
    expect(await page.$('iframe')).toBeNull()
    await page.evaluate((home) => {
      const actor = { name: 'Orbit', kind: 'agent', color: '#308' } as const
      window.room.deliver({ type: 'frame:streaming', frameId: home.id, active: true, actor })
      window.room.deliver({ type: 'frame:updated', frame: { ...home, html: '<h1>Working</h1>' }, actor })
    }, home)
    await page.waitForFunction(() => window.loadingState().frames.home === '<h1>Working</h1>')
    expect(await page.$('iframe')).toBeNull()
    await page.click('[data-frame-preview="home"]')
    await page.waitForSelector('iframe[title="home"]')
    // A normal pagehide clears the marker.
    await open('', ['first'], [home])
    await page.waitForSelector('iframe[title="home"]')
  })

  it('distinguishes a slow join from a ready, empty canvas', async () => {
    await joinRoom('')
    await page.waitForSelector('[data-page-loading]', { visible: true })
    expect(await page.$eval('[data-page-loading]', (el) => el.textContent)).toBe('Loading canvas…')
    /* The stage is inert. Send the click anyway to verify the tool stays off. */
    await page.click('button[aria-label="Frame"]', { checkCoverage: false })
    await page.keyboard.press('f')
    expect(await page.$('[data-drawing-hint]')).toBeNull()
    expect(await page.$eval('.stage', (el) => el.hasAttribute('inert'))).toBe(true)

    await deliverCanvas([], [])
    await page.waitForSelector('[data-page-loading]', { hidden: true })
    expect(await page.$eval('.stage', (el) => el.hasAttribute('inert'))).toBe(false)
    await page.keyboard.press('f')
    await page.waitForSelector('[data-drawing-hint]')
  })

  it('only offers to add the first frame once the Layers panel knows the page is empty', async () => {
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.waitForSelector('[data-page-loading]')
    const add = 'button[aria-label="New frame"]'
    expect(await page.$eval('[role="tree"]', (el) => el.textContent)).not.toContain('No frames yet')
    expect(await page.$eval(add, (el) => el.hasAttribute('disabled'))).toBe(true)

    await page.evaluate(() => window.canvasPageHarness.seed([]))
    await page.waitForSelector('[data-slot="pages-panel"]')
    expect(await page.$eval('[role="tree"]', (el) => el.textContent)).toContain('No frames yet')
    expect(await page.$eval(add, (el) => el.hasAttribute('disabled'))).toBe(false)
  })

  it('keeps the opening message while the first page is still on its way', async () => {
    await joinRoom('')
    await page.waitForSelector('[data-page-loading]')
    await deliverCanvas([])
    await page.waitForFunction(() => window.room.sent.some((message) => message.type === 'page:load'))
    expect(await page.$eval('[data-page-loading]', (el) => el.textContent)).toBe('Loading canvas…')
    await deliverPage('first', [home])
    await page.waitForSelector('iframe[title="home"]')
    expect(await page.$('[data-page-loading]')).toBeNull()
  })

  it('asks for another page when it opens, and shows it once its frames arrive', async () => {
    const join = await open('', ['first'])
    expect(join).toMatchObject({ type: 'join', canvasId: 'c' })
    await page.waitForSelector('iframe[title="home"]')
    expect(await pageLoads()).toEqual([])

    await page.evaluate(() => window.openPage('second'))
    await page.waitForFunction(() => window.room.sent.some((message) => message.type === 'page:load'))
    expect(await pageLoads()).toEqual(['second'])
    /* nothing of the page is drawn from HTML this browser does not have; the stage says it is on its way */
    expect(await page.$('iframe[title="target"]')).toBeNull()
    await page.waitForSelector('[data-page-loading]')
    expect(await page.$eval('[data-page-loading]', (el) => el.textContent)).toBe('Loading page…')

    await deliverPage('second', [target])
    await page.waitForSelector('iframe[title="target"]')
    expect(await page.$('[data-page-loading]')).toBeNull()
    expect((await page.evaluate(() => window.loadingState())).frames.target).toBe(target.html)

    /* back and forth again: both pages are held now, nothing more is asked for */
    await page.evaluate(() => window.openPage('first'))
    await page.waitForSelector('iframe[title="home"]')
    await page.evaluate(() => window.openPage('second'))
    await page.waitForSelector('iframe[title="target"]')
    expect(await pageLoads()).toEqual(['second'])
    expect(await page.$('[data-page-loading]')).toBeNull()
  })

  it('reads a held page again after the room sent one of its frames without HTML', async () => {
    await open('', ['first'])
    await page.waitForSelector('iframe[title="home"]')
    await page.evaluate(() => window.openPage('second'))
    await deliverPage('second', [target])
    await page.waitForSelector('iframe[title="target"]')
    await page.evaluate(() => window.openPage('first'))
    await page.waitForSelector('iframe[title="home"]')

    /* an edit made while this browser held the page but the room could not send its HTML */
    const { html: _html, ...meta } = { ...target, name: 'target', updatedAt: 5 }
    await page.evaluate(
      (frame) =>
        window.room.deliver({ type: 'frame:updated', frame, actor: { name: 'Ada', kind: 'user', color: '#f00' } }),
      meta,
    )
    await page.waitForFunction(() => window.loadingState().stalePages.includes('second'))
    await page.evaluate(() => window.openPage('second'))
    await page.waitForFunction(() => window.room.sent.filter((message) => message.type === 'page:load').length === 2)
    expect(await page.$('iframe[title="target"]')).toBeNull()
    await deliverPage('second', [{ ...target, html: '<h1>Edited</h1>', updatedAt: 5 }])
    await page.waitForSelector('iframe[title="target"]')
    expect((await page.evaluate(() => window.loadingState())).frames.target).toBe('<h1>Edited</h1>')
  })

  it('opens an element link to a page this browser has not read yet', async () => {
    await open('', ['first'])
    await page.waitForSelector('iframe[title="home"]')
    await page.evaluate(() => {
      history.pushState(null, '', '?frame=target&element=one000')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await page.waitForFunction(() => window.loadingState().activePageId === 'second')
    await page.waitForFunction(() => window.room.sent.some((message) => message.type === 'page:load'))
    await deliverPage('second', [target])
    await page.waitForFunction(() => window.loadingState().selectedElement?.selector === '#one')
    expect((await page.evaluate(() => window.loadingState())).selectedId).toBe('target')
  })

  it('asks the room, on joining, for the page the link opens on', async () => {
    const join = await open('?frame=target&element=one000', ['second'])
    expect(join).toMatchObject({ frameId: 'target' })
    await page.waitForFunction(() => window.loadingState().selectedElement?.selector === '#one')
    expect(await pageLoads()).toEqual([])
  })

  it('flies to a frame on a page this browser has not read, and stays on it when the page arrives', async () => {
    const far = { ...frame('far', 'second', '<h1>Far</h1>'), x: 3000, y: 2000 }
    await open('', ['first'], [home, far])
    await page.waitForSelector('iframe[title="home"]')
    const before = await page.evaluate(() => window.camera())

    await page.evaluate(() => window.flyTo('far'))
    await page.waitForFunction(() => window.room.sent.some((message) => message.type === 'page:load'))
    /* the camera glides to the frame's box while its HTML is on its way */
    await new Promise((resolve) => setTimeout(resolve, 900))
    const flown = await page.evaluate(() => window.camera())
    expect(flown).not.toEqual(before)

    await deliverPage('second', [far])
    await page.waitForSelector('iframe[title="far"]')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await page.evaluate(() => window.camera())).toEqual(flown)
  })
})
