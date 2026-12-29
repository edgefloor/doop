import type { Page } from 'puppeteer-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { TONDO_ATTR } from '../shared/tondoAttrs'
import type { ServerMessage } from '../shared/types'
import { frameBarrier, nextFrames, pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { canvasFrame, prepareCanvasPage } from './canvasPageFixture'

declare global {
  interface Window {
    presentationSocket: WebSocket
  }
}

/* Canvas order deliberately disagrees with the link. Outside stays visible even when the deck is empty. */
const canvasOrder = ['outside', 'ticket', 'fare', 'cabins', 'map', 'cover']
const slides = ['cover', 'map', 'cabins', 'fare', 'ticket']
const actor = { name: 'Designer', kind: 'user', color: '#000' } as const

function screen(id: string, hidden = false) {
  const link =
    id === 'map' ? `<button ${TONDO_ATTR.on}="click" ${TONDO_ATTR.action}="navigate:outside">Exit</button>` : ''
  return {
    ...canvasFrame({ id, name: id, x: canvasOrder.indexOf(id) * 500, y: 0, width: 400, height: 300 }),
    html: `<body><h1 id="${id}">${id}</h1>${link}</body>`,
    hidden,
  }
}

describe.skipIf(!findBrowserPath())('live presentation links', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let page: Page

  beforeAll(async () => {
    /* Serve index.html at the public route, including on a real reload. All API calls stay mocked. */
    web = await serveBuilt({})
  })
  afterAll(() => web?.close())

  beforeEach(async () => {
    page = await pages.open()
    await prepareCanvasPage(page)
    /* Keep the fixture's inert socket and deliver room messages to the actual route's listener. */
    await page.evaluateOnNewDocument(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL) {
          super(url)
          window.presentationSocket = this
        }
      }
    })
    await page.goto(`${web.origin}/c/c/proto?slide=${slides.join('&slide=')}`)
    await snapshot()
    await shown('cover')
  })

  async function deliver(message: ServerMessage) {
    await page.evaluate((message) => {
      window.presentationSocket.onmessage!(new MessageEvent('message', { data: JSON.stringify(message) }))
    }, message)
  }

  async function snapshot(hidden: string[] = []) {
    await page.waitForFunction(() => !!window.presentationSocket?.onmessage)
    const frames = canvasOrder.map((id) => screen(id, hidden.includes(id)))
    await deliver({
      type: 'init',
      canvas: { id: 'c', name: 'Trip', frames, role: 'view', createdAt: 0, updatedAt: 0 },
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
  }

  async function setHidden(id: string, hidden: boolean) {
    await deliver({ type: 'frame:updated', frame: screen(id, hidden), actor })
    await nextFrames(page)
  }

  async function shown(id: string) {
    const iframe = await page.waitForSelector(`[data-proto-role="still"] iframe[title="${id}"]`, { visible: true })
    const content = await iframe!.contentFrame()
    await content.waitForSelector(`h1#${id}`, { visible: true })
    const url = new URL(page.url())
    expect(url.pathname).toBe('/c/c/proto')
    expect(url.searchParams.getAll('slide')).toEqual(slides)
    expect(url.searchParams.get('frame')).toBe(id === slides[0] ? null : id)
    return content
  }

  async function jump(id: string) {
    await page.locator('[data-proto-frame-menu]').click()
    await page.locator(`[data-proto-jump="${id}"]`).click()
    return shown(id)
  }

  it('blocks an authored link to a visible canvas frame outside the presentation', async () => {
    const map = await jump('map')
    await frameBarrier(page, 'iframe[title="map"]')
    await map.click('button')
    await page.waitForSelector('[data-prototype-player] [role="status"]', { visible: true })
    await shown('map')
  })

  it('keeps the active slide by id, then takes the next survivor or nearest earlier slide', async () => {
    await jump('cabins')
    await setHidden('map', true)
    await shown('cabins')
    await setHidden('map', false)
    await setHidden('fare', true)
    await shown('cabins')
    await setHidden('cabins', true)
    await shown('ticket')
    await deliver({ type: 'frame:deleted', frameId: 'ticket', actor })
    await shown('map')
    await setHidden('cabins', false)
    await shown('map')
    await page.keyboard.press('ArrowRight')
    await shown('cabins')
  })

  it('repairs a stale resume link on reload without dropping hidden slides or adding a visit', async () => {
    await jump('map')
    await page.reload()
    await snapshot(['map', 'cabins'])
    await shown('fare')
    await page.goBack()
    await shown('cover')
    await page.goForward()
    await shown('fare')
  })

  it('repairs stale Back and Forward entries in place as their destinations disappear', async () => {
    await jump('map')
    await jump('ticket')
    await setHidden('map', true)
    await page.goBack()
    await shown('cabins')
    await page.goBack()
    await shown('cover')
    await setHidden('map', false)
    await deliver({ type: 'frame:deleted', frameId: 'ticket', actor })
    await page.goForward()
    await shown('cabins')
    await page.goForward()
    await shown('fare')
  })

  it('stays inside the subset through an empty room snapshot and resumes when the slides return', async () => {
    await jump('cabins')
    await snapshot(slides)
    await page.waitForSelector('[data-prototype-player]', { hidden: true })
    expect(await page.$(`iframe[${TONDO_ATTR.protoFrame}]`)).toBeNull()
    expect(new URL(page.url()).searchParams.getAll('slide')).toEqual(slides)
    await snapshot()
    await shown('cabins')
  })
})
