import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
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
    setTestCamera: (vp: { x: number; y: number; zoom: number }) => void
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

  it('keeps script state through markup edits and boots a clean document for changed scripts', async () => {
    const errors: unknown[] = []
    page.on('pageerror', (e) => errors.push(e))
    const design = (n: number, label: string) =>
      '<p>' + label + '</p><script>const value=' + n + ';window.testValue=String(value)</script>'
    const update = (html: string, updatedAt: number) =>
      page.evaluate(
        (frame) =>
          window.room.deliver({ type: 'frame:updated', frame, actor: { name: 'Ada', kind: 'user', color: '#f00' } }),
        { ...home, html, updatedAt },
      )
    const content = async () => {
      const f = page.frames().find((f) => f !== page.mainFrame())
      return f
        ?.evaluate(() => [
          (window as Window & { testValue?: string }).testValue,
          document.querySelector('p')?.textContent,
        ])
        .catch(() => null)
    }
    await open('', ['first'], [{ ...home, html: design(1, 'one') }])
    await expect.poll(content).toEqual(['1', 'one'])
    const first = page.frames().find((f) => f !== page.mainFrame())
    await update(design(1, 'two'), 1)
    await expect.poll(content).toEqual(['1', 'two'])
    expect(page.frames()).toContain(first)
    await update(design(2, 'three'), 2)
    await expect.poll(content).toEqual(['2', 'three'])
    await update(design(2, 'four'), 3)
    await expect.poll(content).toEqual(['2', 'four'])
    expect(errors).toEqual([])
  })

  const pageLoads = () =>
    page.evaluate(() => window.room.sent.flatMap((message) => (message.type === 'page:load' ? [message.pageId] : [])))

  async function deliverPage(pageId: string, frames: Frame[]) {
    await page.evaluate(
      (pageId, frames) => window.room.deliver({ type: 'page:frames', pageId, frames }),
      pageId,
      frames,
    )
  }

  it('covers an unpredicted populated agent frame until the mobile preview paints', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    const tile = await sharp({ create: { width: 64, height: 256, channels: 3, background: '#ffa' } })
      .jpeg()
      .toBuffer()
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    await page.setRequestInterception(true)
    page.on('request', async (req) => {
      if (!req.url().includes('preview=stage')) return req.continue()
      await promise
      await req.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], [])
    await page.evaluate(
      (frame) => {
        window.room.deliver({
          type: 'frame:created',
          frame,
          actor: { name: 'Artist', kind: 'agent', color: '#348', clientId: 'agent:Artist' },
        })
        window.setTestCamera({ x: 18, y: 120, zoom: 0.26 })
      },
      { ...frame('real', 'first', '<main>Ready</main>'), width: 400, height: 4800 },
    )
    const width = () => page.$eval('[data-agent-drafts]', (c) => (c as HTMLCanvasElement).width)
    try {
      await page.waitForSelector('[data-frame-preview="real"]', { timeout: 4000 })
      await expect.poll(width).toBeGreaterThan(0)
    } finally {
      resolve()
    }
    await expect.poll(width, { timeout: 3500 }).toBe(0)
  })

  it('fits a first agent batch once on a phone and preserves a later manual camera', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    await open('', ['first'], [])
    const actor = { kind: 'agent' as const, name: 'Artist', clientId: 'agent:Artist', color: '#348' }
    expect(await page.evaluate(() => innerWidth)).toBe(390)
    const frames = [0, 462, 924].map((x) => ({ ...frame('f' + x, 'first', ''), x, width: 402, height: 874 }))
    const upcoming = frames.map(({ x, y, width, height }) => ({
      pageId: 'first',
      x,
      y,
      width,
      height,
      label: 'Queued',
    }))
    const create = (i: number) =>
      page.evaluate(
        (actor, frames, upcoming, i) => {
          window.room.deliver({
            type: 'presence:join',
            presence: {
              ...actor,
              draftFrameIds: frames.slice(0, i + 1).map((f) => f.id),
              upcomingFrames: upcoming.slice(i),
            },
          })
          window.room.deliver({ type: 'frame:created', frame: frames[i]!, actor })
        },
        actor,
        frames,
        upcoming,
        i,
      )
    await create(0)
    const camera = () => page.evaluate(() => window.camera())
    await expect.poll(async () => (await camera()).zoom).toBeLessThan(0.3)
    const initial = await camera()
    expect(initial.x).toBeGreaterThanOrEqual(0)
    expect(initial.x + 1326 * initial.zoom).toBeLessThanOrEqual(390)
    await create(1)
    expect(await camera()).toEqual(initial)
    const manual = { x: 22, y: 44, zoom: 1.5 }
    await page.evaluate((v) => window.setTestCamera(v), manual)
    await create(2)
    expect(await camera()).toEqual(manual)
  })

  it.each([false, true])('shares one draft layer until visible content arrives (mobile %s)', async (mobile) => {
    if (mobile)
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 })
    if (mobile) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    const previews: string[] = []
    const tile = await sharp({ create: { width: 128, height: 256, channels: 3, background: '#ffa' } })
      .jpeg()
      .toBuffer()
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.setRequestInterception(true)
    page.on('request', async (req) => {
      if (!req.url().includes('preview=stage')) return req.continue()
      previews.push(req.url())
      await ready
      await req.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    const frames = ['first', 'second', 'third'].map((id, i) => ({
      ...frame(id, 'first', ''),
      x: i * 420,
      width: 400,
      height: 800,
    }))
    const agent = { name: 'Artist', kind: 'agent' as const, color: '#348', clientId: 'agent:Artist' }
    await open('', ['first'], [])
    const label = () => page.$eval('[data-agent-drafts]', (el) => el.getAttribute('aria-label'))
    const zoom = mobile ? 0.26 : 0.78
    const position = { x: 18, y: 120, zoom }
    await page.evaluate((v) => window.setTestCamera(v), position)
    const opacity = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('[data-agent-drafts]')!
        if (!c.width) return []
        const box = c.getBoundingClientRect()
        const v = window.camera()
        return [0, 1, 2].map(
          (i) =>
            c
              .getContext('2d')!
              .getImageData(
                ((v.x + (i * 420 + 200) * v.zoom) * c.width) / box.width,
                ((v.y + 400 * v.zoom) * c.height) / box.height,
                1,
                1,
              ).data[3],
        )
      })
    const upcoming = frames.map(({ x, y, width, height }, i) => ({
      pageId: 'first',
      width,
      height,
      x,
      y,
      label: i ? 'Queued' : 'Creating a screen…',
    }))
    await page.evaluate(
      (agent, upcomingFrames) => {
        window.room.deliver({ type: 'presence:join', presence: { ...agent, upcomingFrames } })
      },
      agent,
      upcoming,
    )
    await expect.poll(label).toBe('Creating a screen…, Queued')
    await expect.poll(opacity).toEqual([255, 255, 255])
    if (mobile) {
      // Pan a partially clipped screen. The white lettering must travel
      // with its center, independently of the visible intersection.
      const textCenter = (y: number) =>
        page.evaluate((y) => {
          window.setTestCamera({ x: -5, y, zoom: 1 })
          const c = document.querySelector<HTMLCanvasElement>('[data-agent-drafts]')!
          const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
          let min = Infinity,
            max = 0
          for (let i = 0; i < data.length; i += 4) {
            if (data[i]! < 230 || data[i + 3]! < 180) continue
            const row = Math.floor(i / 4 / c.width)
            min = Math.min(min, row)
            max = Math.max(max, row)
          }
          return (((min + max) / 2) * c.getBoundingClientRect().height) / c.height
        }, y)
      const first = await textCenter(-140)
      expect(Math.abs(first - 260)).toBeLessThan(4)
      expect(Math.abs(first - (await textCenter(-240)) - 100)).toBeLessThan(2)
      await page.evaluate((v) => window.setTestCamera(v), position)
    }
    expect(await page.evaluate(() => window.loadingState().frames)).toEqual({})
    expect(await page.$$('iframe')).toHaveLength(0)
    await page.evaluate((agent) => window.room.deliver({ type: 'presence:leave', clientId: agent.clientId }), agent)
    await expect.poll(opacity).toEqual([])
    for (let i = 0; i < frames.length; i++) {
      const presence = {
        ...agent,
        status: 'Creating a screen…',
        draftFrameIds: frames.slice(0, i + 1).map((f) => f.id),
        upcomingFrames: upcoming.slice(i),
      }
      await page.evaluate((presence) => window.room.deliver({ type: 'presence:join', presence }), presence)
      // The browser can paint after the reservation and before the document arrives.
      await expect.poll(opacity).toEqual([255, 255, 255])
      await page.evaluate(
        (frame, actor) => window.room.deliver({ type: 'frame:created', frame, actor }),
        frames[i]!,
        agent,
      )
      await page.waitForFunction((n) => document.querySelectorAll('[data-agent-draft]').length === n, {}, i + 1)
      expect(await opacity()).toEqual([255, 255, 255])
      await page.evaluate((presence) => window.room.deliver({ type: 'presence:join', presence }), {
        ...presence,
        upcomingFrames: upcoming.slice(i + 1),
      })
      await expect.poll(opacity).toEqual([255, 255, 255])
    }
    await expect.poll(opacity).toEqual([255, 255, 255])
    expect(await page.$$('iframe')).toHaveLength(0)
    await expect.poll(async () => (await page.$$('[data-agent-cursor]')).length).toBe(1)
    expect(await page.$$('[data-agent-drafts]')).toHaveLength(1)
    expect(
      await page.$eval('[data-agent-drafts]', (c) => (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height),
    ).toBeLessThanOrEqual(1_000_000)
    expect(previews).toEqual([])
    const pixels = () => page.$eval('[data-agent-drafts]', (c) => (c as HTMLCanvasElement).toDataURL())
    const before = await pixels()
    if (mobile) {
      await page.evaluate(() => new Promise((r) => setTimeout(r, 150)))
      expect(await pixels()).toBe(before)
    } else await expect.poll(async () => (await pixels()) !== before).toBe(true)
    await expect.poll(label).toBe('Designing…, Queued')
    const beforeText = await pixels()
    await page.evaluate(
      (agent) =>
        window.room.deliver({
          type: 'presence:join',
          presence: {
            ...agent,
            draftFrameIds: ['first', 'second', 'third'],
            loadingFrame: { frameId: 'first', label: 'Drawing illustrations…' },
          },
        }),
      agent,
    )
    await expect.poll(label).toBe('Drawing illustrations…, Queued')
    await expect.poll(async () => (await pixels()) !== beforeText).toBe(true)
    expect(await page.$$('iframe')).toHaveLength(0)
    expect(await page.evaluate(() => window.loadingState().frames.first)).toBe('')
    await page.evaluate(
      (f, agent, streaming) => {
        if (streaming) window.room.deliver({ type: 'frame:streaming', frameId: f.id, active: true, actor: agent })
        window.room.deliver({
          type: 'frame:updated',
          frame: { ...f, updatedAt: 10, html: '<main>Gift box</main>' },
          actor: agent,
        })
        window.room.deliver({
          type: 'presence:join',
          presence: { ...agent, status: 'Working', activeFrameId: f.id, draftFrameIds: ['second', 'third'] },
        })
      },
      mobile ? { ...frames[0]!, height: 4800 } : frames[0]!,
      agent,
      mobile,
    )
    if (mobile) {
      await page.waitForSelector('[data-frame-preview="first"]')
      // Even a long stream must not reveal the frame name while the
      // preview renderer is intentionally waiting for the last chunk.
      await page.evaluate(() => {
        const now = performance.now.bind(performance)
        performance.now = () => now() + 15000
        document.dispatchEvent(new Event('visibilitychange'))
        performance.now = now
      })
      expect(await opacity()).toEqual([255, 255, 255])
      expect(previews).toEqual([])
      await page.evaluate((actor) => {
        window.room.deliver({ type: 'frame:streaming', frameId: 'first', active: false, actor })
      }, agent)
      await expect.poll(() => previews.length).toBe(1)
      expect(await opacity()).toEqual([255, 255, 255])
      expect(await page.$$('iframe')).toHaveLength(0)
    }
    release()
    await expect.poll(opacity, { timeout: 3500 }).toEqual([0, 255, 255])
    await page.waitForSelector('[data-agent-edge]')
    await page.evaluate((agent) => {
      window.room.deliver({
        type: 'editing',
        clientId: agent.clientId,
        frameId: 'first',
        focus: { kind: 'read', updatedAt: 10 },
      })
      window.room.deliver({ type: 'frame:deleted', frameId: 'third', actor: agent })
    }, agent)
    await expect.poll(opacity).toEqual([0, 255, 0])
    expect(await page.$$('[data-agent-edge]')).toHaveLength(0)
    await page.evaluate((id) => window.room.deliver({ type: 'presence:leave', clientId: id }), agent.clientId)
    await expect.poll(opacity).toEqual([])
    expect(await page.$$('[data-agent-draft]')).toHaveLength(0)
  })

  it('announces an unchanged selection and viewport after the room accepts a reconnect', async () => {
    await open('?frame=home', ['first'])
    await page.waitForFunction(() => window.loadingState().selectedId === 'home')
    await page.evaluate(() =>
      window.room.deliver({
        type: 'presence:join',
        presence: {
          name: 'Doop',
          clientId: 'agent:Doop',
          kind: 'agent',
          color: '#765',
          status: 'Editing',
          activeFrameId: 'home',
        },
      }),
    )
    await page.waitForSelector('[data-agent-cursor]')
    await page.evaluate(() => {
      window.room.sent.length = 0
      window.room.drop()
    })
    await page.waitForFunction(() => window.room.sent.some((m) => m.type === 'join'))
    expect(await page.evaluate(() => window.loadingState().connected)).toBe(false)
    expect(await page.$('[data-agent-cursor]')).toBeNull()
    await page.evaluate(() => {
      window.room.sent.length = 0
    })
    await deliverCanvas(['first'])
    await page.waitForFunction(() => window.room.sent.some((m) => m.type === 'viewport'))
    expect(await page.evaluate(() => window.room.sent)).toContainEqual({ type: 'editing', frameId: 'home' })
  })

  it('keeps frame focus stable through stream mutations and honors explicit pointer packets', async () => {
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
    await expect.poll(marker).toBe('100px 100px')
    await post(100)
    await page.waitForFunction(() => window.loadingState().frames.home?.includes('top:100px'))
    expect(await marker()).toBe('100px 100px')
    await page.evaluate((clientId) => window.room.deliver({ type: 'cursor', clientId, x: 12, y: 15 }), clientId)
    await expect.poll(marker).toBe('12px 15px')
    expect(await page.$$(cursor)).toHaveLength(1)
    await page.evaluate((clientId) => window.room.deliver({ type: 'presence:leave', clientId }), clientId)
    await page.waitForSelector(cursor, { hidden: true })
  })

  it('locates only the announced element on its acknowledged revision and holds focus while thinking', async () => {
    await open('', ['first'])
    const agent = { name: 'Doop', kind: 'agent', color: '#765' } as const
    const clientId = 'agent:Doop'
    const cursor = '[data-agent-cursor="agent:Doop"]'
    await page.evaluate(
      (agent, clientId) => {
        window.room.deliver({
          type: 'presence:join',
          presence: { ...agent, clientId, status: 'Editing', activeFrameId: 'home' },
        })
      },
      agent,
      clientId,
    )
    await page.waitForSelector(cursor)
    const marker = () => page.$eval(cursor, (el) => (el as HTMLElement).style.translate)
    for (const top of [20, 100]) {
      await page.evaluate(
        (frame, actor, top) => {
          const html = `<body style="margin:0"><div style="position:absolute;width:60px;height:40px;left:20px;top:${top}px">New</div></body>`
          window.room.deliver({
            type: 'editing',
            clientId: 'agent:Doop',
            frameId: frame.id,
            focus: { kind: 'element', updatedAt: top, selector: 'body > div:nth-of-type(1)' },
          })
          window.room.deliver({
            type: 'frame:updated',
            frame: {
              ...frame,
              updatedAt: top,
              html: html.replace('</body>', '<footer>Unrelated change</footer></body>'),
            },
            actor,
            receipt: 'edit-' + top,
          })
        },
        home,
        agent,
        top,
      )
      await expect.poll(marker).toBe(`50px ${top + 20}px`)
      await page.waitForFunction(
        (top) => window.room.sent.some((m) => m.type === 'frame:rendered' && m.receipt === 'edit-' + top),
        {},
        top,
      )
    }
    await page.evaluate((clientId) => {
      window.room.deliver({ type: 'status', clientId, status: 'Writing a script · 4 KB' })
    }, clientId)
    await page.waitForFunction(() =>
      document.querySelector('[data-agent-cursor]')?.textContent?.includes('Writing a script'),
    )
    expect(await marker()).toBe('50px 120px')
    await page.evaluate((clientId) => window.room.deliver({ type: 'editing', clientId, frameId: null }), clientId)
    await page.waitForSelector(cursor, { hidden: true })
  })

  it('projects an inspection through frame rotation and ignores stale coordinates on another revision', async () => {
    const frame = { ...home, x: 100, y: 200, rotation: 90 }
    await open('', ['first'], [frame])
    const cursor = '[data-agent-cursor]'
    const marker = () => page.$eval(cursor, (el) => (el as HTMLElement).style.translate)
    await page.evaluate(
      (frame) =>
        window.room.deliver({
          type: 'presence:join',
          presence: {
            clientId: 'agent:reader',
            kind: 'agent',
            color: '#765',
            name: 'Reader',
            activeFrameId: frame.id,
            focus: { kind: 'read', updatedAt: frame.updatedAt, point: { x: 10, y: 30 } },
          },
        }),
      frame,
    )
    await page.waitForSelector(cursor)
    await expect.poll(marker).toBe('270px 210px')
    await page.evaluate(
      (frame) =>
        window.room.deliver({
          type: 'frame:updated',
          frame: { ...frame, updatedAt: 90 },
          actor: { kind: 'user', name: 'Ada', color: '#345' },
        }),
      frame,
    )
    await expect.poll(marker).toBe('200px 300px')
    await page.evaluate(() => window.openPage('second'))
    await page.waitForSelector(cursor, { hidden: true })
  })

  it('draws every phone artboard at 10% with bounded previews and opens just the tapped document', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    // An uneven mobile flow with the longest row spanning the phone.
    const positions = [7, 4, 4, 5].flatMap((columns, row) =>
      Array.from({ length: columns }, (_, column) => ({ x: column * 520, y: row * 942 })),
    )
    const frames = positions.map((position, i) => ({
      ...frame('mobile' + i, 'first', '<h1>Mobile</h1>'),
      width: 432,
      height: 802,
      ...position,
    }))
    const tile = await sharp({ create: { width: 138, height: 256, channels: 3, background: '#e8a343' } })
      .jpeg()
      .toBuffer()
    let active = 0
    let peak = 0
    const requests: string[] = []
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (!url.pathname.startsWith('/i/')) return request.continue()
      requests.push(request.url())
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setTimeout(resolve, 30))
      active--
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], frames)
    const overview = { x: 18, y: 180, zoom: 0.1 }
    await page.evaluate((vp) => window.setTestCamera(vp), overview)
    const counts = () =>
      page.evaluate(() => ({
        live: document.querySelectorAll('iframe').length,
        ready: Array.from(document.querySelectorAll<HTMLImageElement>('[data-frame-preview] img')).filter(
          (el) => el.naturalWidth,
        ).length,
      }))
    await expect.poll(counts, { timeout: 3500 }).toEqual({ live: 0, ready: 20 })
    expect(peak).toBeLessThanOrEqual(3)
    expect(requests).toHaveLength(20)
    expect(requests.every((url) => new URL(url).searchParams.get('edge') === '256')).toBe(true)
    const sources = () =>
      page.$$eval('[data-frame-preview] img', (images) => images.map((el) => (el as HTMLImageElement).src).sort())
    const originals = await sources()
    const pixels = await page.$$eval('[data-frame-preview] img', (images) =>
      images.reduce(
        (sum, el) => sum + (el as HTMLImageElement).naturalWidth * (el as HTMLImageElement).naturalHeight,
        0,
      ),
    )
    expect(pixels).toBeLessThanOrEqual(1_000_000)
    // Move between opposite corners and the overview. A removed document
    // must not remain in the parking area or be replaced by a bare name.
    const profile = process.env.TONDO_PROFILE_MOBILE === '1' ? await page.createCDPSession() : null
    const samples = []
    for (const index of profile ? frames.keys() : [18, 0, 7]) {
      const f = frames[index]!
      await page.evaluate((vp) => window.setTestCamera(vp), { x: -f.x, y: -f.y, zoom: 1 })
      await page.waitForFunction((name) => document.querySelector('iframe')?.title === name, {}, f.name)
      await expect.poll(counts).toEqual({ live: 1, ready: 0 })
      await page.evaluate((vp) => window.setTestCamera(vp), overview)
      await expect.poll(counts, { timeout: 3500 }).toEqual({ live: 0, ready: 20 })
      expect(page.frames()).toHaveLength(1)
      if (profile) {
        await profile.send('HeapProfiler.collectGarbage')
        const { Documents, Nodes, JSHeapUsedSize } = await page.metrics()
        samples.push({ index, Documents, Nodes, JSHeapUsedSize })
      }
    }
    // Remounts reuse decoded previews. Changing shared styles must
    // invalidate them even though no frame revision changed.
    expect(requests).toHaveLength(20)
    expect(await sources()).toEqual(originals)
    await page.evaluate(() =>
      window.room.deliver({
        type: 'tokens',
        tokens: [],
        themes: ['dark'],
        actor: { name: 'Designer', kind: 'agent', color: '#765' },
      }),
    )
    await expect.poll(() => requests.length, { timeout: 3500 }).toBe(40)
    await expect.poll(async () => (await sources()).filter((src) => originals.includes(src))).toHaveLength(0)
    if (profile) {
      console.table(samples)
      await profile.detach()
    }
    await page.tap('[data-frame-preview="mobile19"]')
    await page.waitForSelector('iframe[title="mobile19"]')
    await expect.poll(counts).toEqual({ live: 1, ready: 19 })
    expect(await page.$eval('[data-frame-title]', (el) => el.getBoundingClientRect().height)).toBe(0)
  })

  it('keeps a phone artboard at its design viewport through selection and overview zooms on WebKit', async () => {
    await page.setViewport({ width: 402, height: 874, hasTouch: true, deviceScaleFactor: 3 })
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' }))
    const site = {
      ...home,
      width: 402,
      height: 874,
      html: '<body style="margin:0"><main style="width:100vw;height:100vh">Ajándékdoboz</main></body>',
    }
    await open('', ['first'], [site])
    const iframe = (await page.waitForSelector('iframe[title="home"]'))!
    const child = (await iframe.contentFrame())!
    await child.waitForSelector('main')
    await page.tap('iframe[title="home"]')
    for (const zoom of [0.52, 0.18, 0.52, 0.37, 0.5, 0.42, 0.32]) {
      await page.evaluate((zoom) => window.setTestCamera({ x: 10, y: 145, zoom }), zoom)
      // Include the delayed density change after the pinch settles.
      await page.evaluate(() => new Promise((done) => setTimeout(done, 330)))
      expect(await iframe.evaluate((el) => Number(el.style.zoom))).toBe(1)
      expect(await child.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([402, 874, 3])
      expect((await iframe.boundingBox())!.width).toBeCloseTo(402 * zoom, 1)
    }
  })

  it('keeps an over-budget mobile WebKit frame on its tile through selection, zoom and a remote edit', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    await page.evaluateOnNewDocument(() =>
      Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }),
    )
    const site = {
      ...home,
      width: 1440,
      height: 2230,
      html: '<body style="margin:0"><h1 style="margin:0;font:100px/2 sans-serif" data-tondo-id="title1">Hello</h1></body>',
    }
    const jpeg = await sharp({ create: { width: 144, height: 223, channels: 3, background: '#ad5' } })
      .jpeg()
      .toBuffer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.pathname !== '/i/home.jpg') return request.continue()
      if (url.searchParams.get('v') === '2') await gate
      await request.respond({ status: 200, contentType: 'image/jpeg', body: jpeg })
    })
    await open('', ['first'], [site])
    await page.waitForSelector('[data-frame-preview="home"] img')
    const original = await page.$eval('[data-frame-preview] img', (img) => (img as HTMLImageElement).src)
    await page.tap('[data-frame-preview="home"]')
    const tile = '[data-preview-pinned] img'
    await page.waitForSelector(tile, { visible: true })
    expect(await page.$eval(tile, (img) => (img as HTMLImageElement).src)).toBe(original)
    const iframe = (await page.waitForSelector('iframe'))!
    const child = (await iframe.contentFrame())!
    await child.waitForSelector('h1')
    const visibility = () => iframe.evaluate((el) => getComputedStyle(el).visibility)
    expect(await visibility()).toBe('hidden')
    await page.evaluate(() => window.setTestCamera({ x: 10, y: 145, zoom: 0.55 }))
    await page.setViewport({ width: 430, height: 800, hasTouch: true, deviceScaleFactor: 3 })
    await page.waitForFunction(() => window.camera().zoom === 0.55)
    const box = (await iframe.boundingBox())!
    await page.touchscreen.tap(box.x + 55, box.y + 55)
    await page.waitForFunction(() => window.loadingState().selectedElement?.frameId === 'home')
    expect(await visibility()).toBe('hidden')
    const receipt = () =>
      page.evaluate(() => window.room.sent.some((m) => m.type === 'frame:rendered' && m.receipt === 'edit'))
    try {
      await page.evaluate(
        (site) =>
          window.room.deliver({
            type: 'frame:updated',
            frame: { ...site, updatedAt: 2, html: site.html.replace('Hello', 'World') },
            actor: { name: 'Orbit', kind: 'agent', color: '#308' },
            receipt: 'edit',
          }),
        site,
      )
      await child.waitForFunction(() => document.querySelector('h1')?.textContent === 'World')
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(await receipt()).toBe(false)
      expect(await visibility()).toBe('hidden')
    } finally {
      release()
    }
    await expect.poll(receipt).toBe(true)
    await page.mouse.click(box.x + 55, box.y + 55, { count: 2 })
    await page.waitForSelector('iframe', { visible: true, timeout: 3000 })
    await page.waitForSelector(tile, { hidden: true })
    await child.waitForFunction(
      () => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable,
    )
    await page.keyboard.press('Escape')
    await page.waitForSelector(tile, { visible: true, timeout: 3000 })
    expect(await visibility()).toBe('hidden')
  })

  it('plays the selected animation only while the settled WebKit density fits, keeping the fallback tile', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' }))
    const site = {
      ...home,
      width: 1440,
      height: 2230,
      html: '<style>@keyframes slide { to { transform:translateX(40px) } } h1 {animation:slide 2s infinite}</style><h1>Motion</h1>',
    }
    const jpeg = await sharp({ create: { width: 144, height: 223, channels: 3, background: '#ad5' } })
      .jpeg()
      .toBuffer()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (new URL(request.url()).pathname !== '/i/home.jpg') return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: jpeg })
    })
    await open('', ['first'], [site])
    const zoom = (zoom: number) => page.evaluate((zoom) => window.setTestCamera({ x: 10, y: 145, zoom }), zoom)
    await zoom(0.12)
    await page.waitForSelector('[data-frame-preview="home"] img')
    await page.tap('[data-frame-preview="home"]')
    const iframe = (await page.waitForSelector('iframe', { visible: true, timeout: 3500 }))!
    const doc = (await iframe.contentFrame())!
    const tile = '[data-preview-pinned] img'
    await doc.waitForFunction(() =>
      document.getAnimations().some((a) => a.playbackRate > 0 && Number(a.currentTime) > 0),
    )
    expect(await page.$eval(tile, (el) => el.closest('[hidden]') !== null)).toBe(true)
    for (const scale of [0.55, 2]) {
      await zoom(scale)
      await page.waitForSelector(tile, { visible: true, timeout: 2000 })
      await page.waitForFunction(
        (scale) => document.querySelector('iframe')?.style.zoom === scale,
        {},
        scale === 2 ? '0.5' : '1',
      )
      expect(await iframe.evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
    }
    await zoom(0.12)
    await page.waitForSelector('iframe', { visible: true, timeout: 2500 })
    expect(await iframe.contentFrame()).toBe(doc)
    await doc.waitForFunction(() => document.getAnimations().some((a) => a.playbackRate > 0))

    // A previous successful probe cannot qualify a later, reflowed viewport.
    await zoom(0.55)
    await page.waitForSelector(tile, { visible: true })
    await doc.evaluate(() => {
      Object.defineProperty(window, 'innerWidth', { value: 720 })
    })
    await page.evaluate(() => {
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'tondo:preview-ready-result' && e.data.viewport?.width === 720)
          document.body.dataset.reflowed = 'yes'
      })
    })
    await zoom(0.12)
    await page.waitForSelector('body[data-reflowed="yes"]', { timeout: 3000 })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    expect(await iframe.evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
    expect(await page.$eval(tile, (el) => el.closest('[hidden]') !== null)).toBe(false)
  })

  it('keeps a phone-density preview over the newly selected document until its image loads', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    const photo = fixtureUrl('hero.jpg')
    const site = { ...home, width: 2400, height: 3200, html: `<img src="${photo}" width="2400" height="3200">` }
    const tile = await sharp({ create: { width: 1152, height: 1536, channels: 3, background: '#ad5' } })
      .jpeg()
      .toBuffer()
    let release!: () => void
    const blocked = new Promise<void>((done) => {
      release = done
    })
    let requested = false
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.href === photo) {
        requested = true
        await blocked
      } else if (url.pathname !== '/i/home.jpg') return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], [site])
    await page.waitForSelector('[data-frame-preview="home"]')
    const response = page.waitForResponse(
      (res) => res.url().includes('/i/home.jpg?') && res.url().includes('edge=1536&'),
    )
    await page.evaluate(() => window.setTestCamera({ x: 15, y: 120, zoom: 0.15 }))
    await response
    await page.waitForSelector('[data-frame-preview] img')
    const original = await page.$eval('[data-frame-preview] img', (img) => (img as HTMLImageElement).src)
    // A connected image behind an opaque iframe would still have the same src.
    const sample = async () => {
      const shot = await page.screenshot({ clip: { x: 190, y: 350, width: 10, height: 10 } })
      return sharp(shot).removeAlpha().raw().toBuffer()
    }
    const before = await sample()
    expect(before[1]).toBeGreaterThan(200)
    expect(before[2]).toBeLessThan(110)
    await page.tap('[data-frame-preview="home"]')
    const cover = '[data-frame-surface] [data-preview-cover] img'
    try {
      await expect.poll(() => requested).toBe(true)
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(await page.$eval(cover, (img) => (img as HTMLImageElement).src)).toBe(original)
      expect(await sample()).toEqual(before)
      expect(await page.$$('iframe')).toHaveLength(1)
    } finally {
      release()
    }
    await page.waitForSelector(cover, { hidden: true, timeout: 3000 })
    expect(await sample()).toEqual(before)
    expect(await page.$$('iframe')).toHaveLength(1)
  })

  it('keeps the original cover through a slow image, a remote replacement and its background and font', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    const site = { ...home, width: 1440, height: 6000, html: `<img src="${fixtureUrl('old.jpg')}">` }
    const jpeg = await sharp({ create: { width: 128, height: 512, channels: 3, background: '#da5' } })
      .jpeg()
      .toBuffer()
    const font = await readFile(new URL('./fixtures/fonts/nunito-sans-bold-italic.woff2', import.meta.url))
    function gate() {
      let resolve!: () => void
      const promise = new Promise<void>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    const old = gate()
    const background = gate()
    const face = gate()
    const seen = new Set<string>()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const file = new URL(request.url()).pathname.split('/').pop()!
      seen.add(file)
      if (file === 'old.jpg') await old.promise
      else if (file === 'new.jpg') await background.promise
      else if (file === 'slow.woff2') {
        await face.promise
        return request.respond({
          status: 200,
          contentType: 'font/woff2',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: font,
        })
      } else if (file !== 'home.jpg') return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: jpeg })
    })
    await open('', ['first'], [site])
    const image = '[data-frame-preview="home"] img'
    const cover = '[data-preview-cover] img'
    await page.waitForSelector(image)
    const original = await page.$eval(image, (el) => (el as HTMLImageElement).src)
    await page.tap(image)
    try {
      await expect.poll(() => seen.has('old.jpg')).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 1400))
      expect(await page.$eval(cover, (el) => (el as HTMLImageElement).src)).toBe(original)
      await page.evaluate(
        (frame) =>
          window.room.deliver({
            type: 'frame:updated',
            frame,
            actor: { name: 'Designer', kind: 'agent', color: '#765' },
          }),
        {
          ...site,
          updatedAt: 1,
          html: `<style>@font-face{font-family:Slow;src:url("${fixtureUrl('slow.woff2')}")}body{font-family:Slow;background:linear-gradient(transparent, transparent),url("${fixtureUrl('new.jpg')}")}</style><body>Replacement</body>`,
        },
      )
      await expect.poll(() => seen.has('new.jpg') && seen.has('slow.woff2')).toBe(true)
      old.resolve()
      await new Promise((resolve) => setTimeout(resolve, 2300))
      expect(await page.$eval(cover, (el) => (el as HTMLImageElement).src)).toBe(original)
      face.resolve()
      const live = page.frames().find((frame) => frame !== page.mainFrame())!
      await live.waitForFunction(() => document.fonts.status === 'loaded')
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(await page.$$(cover)).toHaveLength(1)
    } finally {
      old.resolve()
      background.resolve()
      face.resolve()
    }
    await page.waitForSelector(cover, { hidden: true, timeout: 3000 })
    expect(await page.$$('iframe')).toHaveLength(1)
  })

  it('keeps a failed promotion recoverable and retries with the same preview', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    const site = { ...home, width: 1440, height: 6000, html: `<img src="${fixtureUrl('broken.jpg')}">` }
    const jpeg = await sharp({ create: { width: 128, height: 512, channels: 3, background: '#da5' } })
      .jpeg()
      .toBuffer()
    let broken = true
    let requests = 0
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/i/home.jpg') requests++
      else if (url.href === fixtureUrl('broken.jpg')) {
        if (broken) return request.respond({ status: 404 })
      } else return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: jpeg })
    })
    await open('', ['first'], [site])
    const image = '[data-frame-preview="home"] img'
    const cover = '[data-preview-cover] img'
    await page.waitForSelector(image)
    const original = await page.$eval(image, (el) => (el as HTMLImageElement).src)
    await page.tap(image)
    const retry = '[data-frame-surface] button'
    await page.waitForSelector(retry, { timeout: 3000 })
    expect(await page.$eval(cover, (el) => (el as HTMLImageElement).src)).toBe(original)
    broken = false
    await page.tap(retry)
    await page.waitForSelector(cover, { hidden: true, timeout: 3000 })
    await page.waitForSelector(retry, { hidden: true })
    expect(requests).toBe(1)
    expect(await page.$$('iframe')).toHaveLength(1)
  })

  it('keeps a timed-out cover, ignores a missing reply after reselection and recovers on a new revision', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    const frames = [home, { ...home, id: 'other', name: 'other', x: 1600 }].map((frame) => ({
      ...frame,
      width: 1440,
      height: 6000,
    }))
    frames[0]!.html = '<img src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">'
    const tile = await sharp({ create: { width: 128, height: 512, channels: 3, background: '#da5' } })
      .jpeg()
      .toBuffer()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (!new URL(request.url()).pathname.startsWith('/i/')) return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await page.evaluateOnNewDocument(() => {
      // Only shorten the two preview deadlines. Stall the runtime's image
      // decode even though the browser already has the data URL's bytes.
      const browser: Window = window
      const schedule = browser.setTimeout
      browser.setTimeout = (fn, delay, ...args) =>
        schedule(fn, delay === (window === top ? 11_000 : 10_000) ? (window === top ? 1500 : 500) : delay, ...args)
      if (window !== top) {
        HTMLImageElement.prototype.decode = () => new Promise(() => {})
        return
      }
      window.addEventListener(
        'message',
        (event) => {
          if (event.data?.type !== 'tondo:preview-ready-result') return
          const title = Array.from(document.querySelectorAll('iframe')).find(
            (el) => el.contentWindow === event.source,
          )?.title
          if (title === 'home') document.body.dataset.homeStatus = event.data.status
          if (title === 'other' && !document.body.dataset.dropped) {
            document.body.dataset.dropped = 'yes'
            event.stopImmediatePropagation()
          }
        },
        true,
      )
    })
    await open('', ['first'], frames)
    const homeImage = '[data-frame-preview="home"] img'
    const otherImage = '[data-frame-preview="other"] img'
    const cover = '[data-preview-cover] img'
    const retry = '[data-frame-surface] button'
    await page.waitForSelector(homeImage)
    await page.waitForSelector(otherImage)
    const original = await page.$eval(otherImage, (img) => (img as HTMLImageElement).src)
    await page.tap(homeImage)
    await page.waitForSelector('body[data-home-status="timeout"]', { timeout: 3000 })
    await page.waitForSelector(retry)
    expect(await page.$$(cover)).toHaveLength(1)
    await page.tap(otherImage)
    await page.waitForSelector('body[data-dropped="yes"]')
    await page.waitForSelector(retry, { timeout: 3000 })
    expect(await page.$eval(cover, (img) => (img as HTMLImageElement).src)).toBe(original)
    expect(await page.$$('iframe')).toHaveLength(1)
    await page.evaluate(
      (frame) =>
        window.room.deliver({
          type: 'frame:updated',
          frame,
          actor: { name: 'Designer', kind: 'agent', color: '#765' },
        }),
      { ...frames[1]!, updatedAt: 4, html: '<h1>Recovered</h1>' },
    )
    await page.waitForSelector(cover, { hidden: true, timeout: 3000 })
    expect(await page.$$(retry)).toHaveLength(0)
  })

  it('cancels all three stale decodes before loading the new preview revisions', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    const frames = [0, 1, 2].map((i) => ({
      ...frame('slow' + i, 'first', '<h1>Before</h1>'),
      width: 1440,
      height: 6000,
      x: i * 1500,
    }))
    const tile = await sharp({ create: { width: 128, height: 512, channels: 3, background: '#da5' } })
      .jpeg()
      .toBuffer()
    const requests: string[] = []
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (!url.pathname.startsWith('/i/')) return request.continue()
      requests.push(url.searchParams.get('v')!)
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await joinRoom('')
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode
      const stalled: HTMLImageElement[] = []
      HTMLImageElement.prototype.decode = function () {
        if (!this.src.startsWith('blob:') || stalled.length === 3) return decode.call(this)
        stalled.push(this)
        const watch = new MutationObserver(() => {
          if (stalled.every((img) => !img.hasAttribute('src'))) document.body.dataset.cancelled = 'yes'
        })
        watch.observe(this, { attributes: true, attributeFilter: ['src'] })
        document.body.dataset.stalled = String(stalled.length)
        return new Promise(() => {})
      }
    })
    await deliverCanvas(['first'], frames)
    await page.waitForSelector('body[data-stalled="3"]', { timeout: 3500 })
    await page.evaluate((frames) => {
      for (const frame of frames)
        window.room.deliver({
          type: 'frame:updated',
          frame: { ...frame, updatedAt: 1, html: '<h1>After</h1>' },
          actor: { name: 'Designer', kind: 'agent', color: '#765' },
        })
    }, frames)
    await page.waitForSelector('body[data-cancelled="yes"]', { timeout: 2000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-frame-preview] img').length === 3, {
      timeout: 3500,
    })
    expect(requests).toEqual(['0', '0', '0', '1', '1', '1'])
  })

  it('discards obsolete mobile previews when rapidly crossing a 100-frame page', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    const frames = Array.from({ length: 100 }, (_, i) => ({
      ...frame('tile' + i, 'first', '<h1>Artwork</h1>'),
      width: 300,
      height: 500,
      x: (i % 10) * 360,
      y: Math.floor(i / 10) * 550,
    }))
    const tile = await sharp({ create: { width: 77, height: 128, channels: 3, background: '#cda' } })
      .jpeg()
      .toBuffer()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (!new URL(request.url()).pathname.startsWith('/i/')) return request.continue()
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], frames)
    const overview = { x: 10, y: 120, zoom: 0.1 }
    const mounted = await page.evaluate(async (vp) => {
      let count = 0
      const watch = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && (node.matches('iframe') || node.querySelector('iframe'))) count++
          }
        }
      })
      watch.observe(document.body, { childList: true, subtree: true })
      for (let i = 0; i < 12; i++) {
        window.setTestCamera(i % 2 ? vp : { x: -i * 180, y: -i * 275, zoom: 1 })
        await new Promise(requestAnimationFrame)
      }
      watch.disconnect()
      return count
    }, overview)
    expect(mounted).toBe(0)
    await page.waitForFunction(() => document.querySelectorAll('[data-frame-preview] img').length === 100)
    expect(await page.$$('iframe')).toHaveLength(0)
    await page.tap('[data-frame-preview="tile99"]')
    await page.waitForSelector('iframe[title="tile99"]')
    expect(await page.$$('iframe')).toHaveLength(1)
  })

  it('keeps the mounted phone document when a small pan changes which visible frame is closest', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    const first = { ...home, width: 1080, height: 1350 }
    const second = { ...first, id: 'next', name: 'next', x: 1200 }
    await open('', ['first'], [first, second])
    await page.waitForSelector('iframe')
    const live = await page.$('iframe')
    for (const x of [36, -10]) {
      await page.evaluate((x) => window.setTestCamera({ x, y: 310, zoom: 0.16 }), x)
      await new Promise((resolve) => setTimeout(resolve, 180))
      expect(await page.evaluate((node) => node === document.querySelector('iframe'), live)).toBe(true)
    }
    expect(await page.$$('[data-frame-preview]')).toHaveLength(1)
    const title = await page.$eval('iframe', (iframe) => iframe.title)
    await page.evaluate(() => window.setTestCamera({ x: 800, y: 310, zoom: 0.16 }))
    await page.waitForSelector('iframe', { hidden: true })
    await page.evaluate(() => window.setTestCamera({ x: -10, y: 310, zoom: 0.16 }))
    await page.waitForSelector('iframe')
    expect(await page.$eval('iframe', (iframe) => iframe.title)).toBe(title)
  })

  it('keeps a phone preview across pan, component changes and a full-budget replacement decode', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true, deviceScaleFactor: 3 })
    const site = { ...home, width: 2400, height: 2400, html: '<div data-tondo-instance="used">A</div>' }
    const tile = await sharp({ create: { width: 2048, height: 2048, channels: 3, background: '#abc' } })
      .jpeg()
      .toBuffer()
    let requests = 0
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (new URL(request.url()).pathname !== '/i/home.jpg') return request.continue()
      requests++
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], [site])
    const selector = '[data-frame-preview="home"] img'
    await page.waitForSelector(selector)
    const shown = () => page.$eval(selector, (el) => (el as HTMLImageElement).src)
    const first = await shown()
    const before = requests
    const component = (id: string) =>
      page.evaluate((id) => {
        window.room.deliver({
          type: 'component',
          id,
          component: {
            id,
            name: id,
            template: '<div/>',
            description: '',
            css: '',
            rawCss: '',
            head: [],
            props: [],
            slots: [],
            rev: 1,
            mainFrameId: null,
            createdAt: 0,
            updatedAt: 1,
            updatedBy: 'Orbit',
          },
          actor: { name: 'Orbit', kind: 'agent', color: '#765' },
        })
      }, id)
    await component('other')
    await new Promise((resolve) => setTimeout(resolve, 220))
    expect(requests).toBe(before)
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this)
        document.body.dataset.decoding = 'yes'
        await new Promise((resolve) => window.addEventListener('finish-decode', resolve, { once: true }))
      }
    })
    await component('used')
    await page.waitForSelector('body[data-decoding]')
    expect(await shown()).toBe(first)
    await page.evaluate(() => window.setTestCamera({ x: 900, y: 0, zoom: 0.3 }))
    await page.waitForSelector(selector, { hidden: true })
    await page.evaluate(() => {
      window.setTestCamera({ x: 0, y: 0, zoom: 0.3 })
      delete document.body.dataset.decoding
    })
    await page.waitForSelector('body[data-decoding]')
    expect(await shown()).toBe(first)
    await page.evaluate(() => window.dispatchEvent(new Event('finish-decode')))
    await expect.poll(shown).not.toBe(first)
  })

  it('keeps the previous preview during a stream and until the final revision decodes', async () => {
    await page.setViewport({ width: 390, height: 844, hasTouch: true })
    const site = { ...home, width: 1440, height: 6000 }
    const actor = { name: 'Orbit', color: '#308', kind: 'agent' } as const
    const tile = await sharp({ create: { width: 30, height: 125, channels: 3, background: '#faa' } })
      .jpeg()
      .toBuffer()
    const requests: string[] = []
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.pathname !== '/i/home.jpg') return request.continue()
      const version = url.searchParams.get('v')!
      requests.push(version)
      if (version === '2') {
        await ready
        if (requests.length === 2) return request.respond({ status: 429, headers: { 'Retry-After': '1' } })
      }
      await request.respond({ status: 200, contentType: 'image/jpeg', body: tile })
    })
    await open('', ['first'], [site])
    const image = '[data-frame-preview="home"] img'
    await page.waitForSelector(image)
    const shown = () => page.$eval(image, (el) => (el as HTMLImageElement).src)
    const previous = await shown()
    await page.evaluate(
      (frame, actor) => {
        window.room.deliver({ type: 'frame:streaming', frameId: frame.id, active: true, actor })
        window.room.deliver({ type: 'frame:updated', frame: { ...frame, updatedAt: 1, html: '<p>Draft</p>' }, actor })
      },
      site,
      actor,
    )
    await page.waitForFunction(() => window.loadingState().frames.home === '<p>Draft</p>')
    expect(await shown()).toBe(previous)
    await page.evaluate(
      (frame, actor) => {
        window.room.deliver({
          type: 'frame:updated',
          frame: { ...frame, updatedAt: 2, html: '<p>Final</p>' },
          actor,
          receipt: 'settled',
        })
        window.room.deliver({ type: 'frame:streaming', frameId: frame.id, active: false, actor })
      },
      site,
      actor,
    )
    await expect.poll(() => requests).toEqual(['0', '2'])
    expect(await shown()).toBe(previous)
    expect(await page.evaluate(() => window.room.sent.some((m) => m.type === 'frame:rendered'))).toBe(false)
    release()
    await expect.poll(shown, { timeout: 3500 }).not.toBe(previous)
    await page.waitForFunction(() =>
      window.room.sent.some((m) => m.type === 'frame:rendered' && m.receipt === 'settled'),
    )
    expect(requests).toEqual(['0', '2', '2'])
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
