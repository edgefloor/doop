import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { frameBarrier, pagePerTest, screenshotPath, serveBuilt, type BuiltServer } from './browser'
import { Client, startServer, type Server } from './harness'

// A series with no descriptions. The oldest variant is past the first page.
function print(n: number) {
  const palette = ['#d3eebb', '#ffae68', '#ff7086', '#99cce4', '#eee2cf', '#cebef4']
  const background = palette[n % palette.length]
  const ink = ['#19395a', '#c1351f', '#23231e'][n % 3]
  const lines = Array.from(
    { length: 15 },
    (_, i) =>
      `<ellipse cx="225" cy="155" rx="${188 - 9 * i}" ry="${136 - 6 * i}" transform="rotate(${((n % 8) - 4) * 9 + i * 3} 225 155)"/>`,
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="450" height="310">
    <rect width="100%" height="100%" fill="${background}"/>
    <g fill="none" stroke="${ink}" stroke-width="4">${lines.join('')}</g>
    <circle cx="${n % 2 ? 110 : 340}" cy="97" r="${35 + n}" fill="${n % 2 ? '#f65529' : '#3540bf'}"/></svg>`
}

describe.skipIf(!findBrowserPath())('using a saved upload in an image fill', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  let owner: Client
  let path: string
  let original: string
  let oldest: string

  async function upload(canvas: string, n: number) {
    const response = await owner.req(canvas + '/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'image/svg+xml' },
      body: print(n),
    })
    expect(response.status).toBe(200)
    return (await response.json()).url as string
  }
  async function html() {
    return (await (await owner.get(path)).json()).frames[0].html as string
  }
  beforeAll(async () => {
    server = await startServer({ RESIDENT_TASK_LIMIT: '0' })
    web = await serveBuilt({
      '/api': { target: server.base },
      '/ws': { target: 'ws://localhost:' + server.port, ws: true },
      '/i/': { target: server.base },
    })
    owner = await new Client(server).signUp('jo@prints.test', 'Jo Santos')
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    const workspaceId = (await (await owner.post('/api/workspaces', { name: 'Offset' })).json()).id
    const canvas = async (name: string) =>
      '/api/canvases/' + (await (await owner.post('/api/canvases', { name, workspaceId })).json()).id
    path = await canvas('Autumn launch')
    const source = await canvas('Proof sheets')
    original = await upload(path, 9)
    oldest = await upload(source, 0)
    for (let i = 1; i <= 21; i++) await upload(source, i)
    const result = await owner.post(path + '/frames', {
      name: 'Exhibition poster',
      width: 520,
      height: 640,
      html: `<!doctype html><body style="margin:0;padding:30px;background:#faf9f2;color:#1c2335;font:16px Arial">
      <header style="display:flex;justify-content:space-between;border-bottom:1px solid;padding-bottom:14px">
        <b>Offset Editions</b><span>Galeria 04 · Lisboa</span>
      </header>
      <h1 style="font:94px Georgia;letter-spacing:-6px;margin:6px 0 16px">In Orbit</h1>
      <img id="print" alt="Orbital print" src="${original}" style="width:460px;height:340px;object-fit:cover;object-position:30% 65%;border-radius:8px">
      <footer style="display:flex;justify-content:space-between;align-items:center;margin-top:42px">
        <b style="font-size:26px">10 Oct — 25 Nov</b><span>New work in print</span>
      </footer></body>`,
    })
    expect(result.ok).toBe(true)
  }, 60_000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })

  it('previews across pages, copies only on confirmation and reuses the saved copy after undo', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 875 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    const shot = (name: string) => page.screenshot({ path: screenshotPath('uploads-' + name + '.png') })
    const click = (name: string) => page.locator('::-p-aria(' + name + '[role="button"])').click()
    const modal = '[data-slot=modal][data-state=open]'
    const tile = modal + ' [data-slot=pressable]'
    const frameImage = async () => {
      const frame = (await (await page.waitForSelector('iframe[title="Exhibition poster"]'))!.contentFrame())!
      const image = (await frame.waitForSelector('img[alt="Orbital print"]'))!
      await image.evaluate((img) => (img as HTMLImageElement).decode())
      return image
    }
    const open = async () => {
      await frameImage()
      await frameBarrier(page, 'iframe[title="Exhibition poster"]')
      await page.locator('[role="treeitem"]:not([data-row-key*="|"])').click()
      await page.locator('[role="treeitem"][data-row-key$="|#print"]').click()
      await click('Image fill')
      await page.waitForSelector('[aria-label="Upload image"]')
      await shot('fill')
      await click('Browse uploads')
      await page.waitForSelector(tile)
    }
    try {
      await page.goto(web.origin + path.replace('/api/canvases/', '/c/'))
      await open()
      await page.locator('::-p-aria(Workspace[role="radio"])').click()
      await page.type(modal + ' input', 'Proof sheets')
      await page.waitForSelector(tile + '[aria-label^="20 · Proof sheets"]')
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLImageElement>('[data-slot=modal] img')).every(
          (img) => img.naturalWidth > 0,
        ),
      )
      await shot('workspace')
      await page.locator(tile + '[aria-label^="20 ·"]').click()
      await page.keyboard.press('ArrowRight')
      await page.waitForSelector(tile + '[aria-label^="21 ·"]:focus')
      await page.keyboard.press('ArrowRight')
      await page.waitForSelector(tile + '[aria-pressed=true][aria-label^="22 ·"]')
      expect(await page.$eval(modal, (el) => el.textContent)).toContain('access to “Autumn launch”')
      expect(await html()).toContain(original)
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('[data-slot=modal] button')).some(
          (el) => el.textContent === 'Copy and use image' && !el.disabled,
        ),
      )
      await shot('copy')
      await click('Copy and use image')
      await page.waitForSelector(modal, { hidden: true })
      await expect.poll(html).not.toContain(original)
      const edited = await html()
      expect(edited).not.toContain(oldest)
      expect(edited).not.toContain('/preview')
      const copy = edited.match(/<img[^>]*src="([^"]+)"/)?.[1]
      expect(copy).toContain('/a/')
      expect(await (await fetch(copy!)).text()).toBe(print(0))
      const image = await frameImage()
      expect(
        await image.evaluate((el) => [getComputedStyle(el).objectPosition, el.clientWidth, el.clientHeight]),
      ).toEqual(['30% 65%', 460, 340])
      const inspectorShows = (url: string) =>
        page.waitForFunction(
          (url) => document.querySelector<HTMLImageElement>('[aria-label="Image fill"] img')?.src === url,
          {},
          url,
        )
      await inspectorShows(copy!)
      await shot('applied')
      await page.keyboard.down('Control')
      await page.keyboard.press('z')
      await page.keyboard.up('Control')
      await expect.poll(html).toContain(original)
      await inspectorShows(original)
      await shot('undo')
      await page.reload()
      await open()
      await page.waitForSelector(tile + '[aria-label^="2 ·"]')
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLImageElement>('[data-slot=modal] img')).every(
          (img) => img.naturalWidth > 0,
        ),
      )
      await shot('local')
      await page.locator(tile + '[aria-label^="1 ·"]').click()
      expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('Copy and use image')
      await click('Use image')
      await expect.poll(html).toContain(copy!)
      await page.reload()
      expect(await (await frameImage()).evaluate((el) => (el as HTMLImageElement).src)).toBe(copy)
      await frameBarrier(page, 'iframe[title="Exhibition poster"]')
      await shot('return')
    } catch (error) {
      await shot('failure')
      throw error
    }
  }, 60_000)

  it('lets a touch user inspect an account upload, handles a refusal, and returns to the current fill', async () => {
    // Use the shared inspector fixture on a phone independently of the phone's panel shell.
    const page = await pages.open()
    await page.setViewport({ width: 360, height: 640, hasTouch: true, isMobile: true })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    const before = await html()
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/use')) {
        void request.respond({ status: 403, contentType: 'application/json', body: '{}' })
      } else void request.continue()
    })
    await page.goto(web.origin + '/tests/fixtures/elementPanel.html')
    const tap = async (selector: string) => (await page.waitForSelector(selector, { visible: true }))!.tap()
    try {
      await page.waitForFunction(() => !!window.elementPanelHarness)
      await page.evaluate(
        ({ canvasId, original }) => {
          window.elementPanelHarness.seed({
            id: 'f',
            canvasId,
            name: 'Proof',
            x: 10,
            y: 15,
            width: 310,
            height: 450,
            createdAt: 0,
            updatedAt: 0,
            updatedBy: 'Jo',
            html: `<body><div id="cover" style="width:220px;height:340px;background:url('${original}') center / cover no-repeat"></div></body>`,
          })
          const store = window.commentPositionStore.getState()
          store.setCanvas({ ...store.canvas!, id: canvasId, name: 'Autumn launch', workspaceId: 'studio' })
          window.elementPanelHarness.select('#cover')
        },
        { canvasId: path.split('/').at(-1)!, original },
      )
      await tap('[aria-label="Image fill"]')
      await tap('::-p-aria(Browse uploads[role="button"])')
      await tap('::-p-aria(My uploads[role="radio"])')
      await page.type('[data-slot=modal] input', 'nonexistent')
      await page.waitForSelector('::-p-text(No matching images)')
      await page.screenshot({ path: screenshotPath('uploads-empty.png') })
      await tap('[aria-label="Clear search"]')
      await page.type('[data-slot=modal] input', 'Proof sheets')
      const first = '[data-slot=modal] [aria-label^="1 · Proof sheets"]'
      await page.waitForFunction(
        (sel) => document.querySelector<HTMLImageElement>(sel + ' img')?.naturalWidth,
        {},
        first,
      )
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLImageElement>('[data-slot=modal] [data-slot=pressable] img'))
          .slice(0, 6)
          .every((img) => img.naturalWidth > 0),
      )
      await page.screenshot({ path: screenshotPath('uploads-touch.png') })
      await tap(first)
      await page.waitForSelector('::-p-aria(Copy and use image[role="button"])', { visible: true })
      await page.screenshot({ path: screenshotPath('uploads-touch-detail.png') })
      await page.locator('::-p-aria(Copy and use image[role="button"])').click()
      await page.waitForSelector('[data-slot=modal] [role=alert]')
      await page.screenshot({ path: screenshotPath('uploads-denied.png') })
      await tap('[data-slot=modal] [aria-label="Back"]')
      await page.waitForSelector(first, { visible: true })
      expect(await page.$(first + ' img')).toBeNull()
      await tap('[data-slot=modal] [aria-label^="2 · Proof sheets"]')
      await page.waitForSelector('::-p-aria(Copy and use image[role="button"])', { visible: true })
      await tap('[data-slot=modal] [aria-label="Previous image"]')
      await page.waitForSelector('[data-slot=modal] [role=alert]')
      expect(await page.$eval('::-p-aria(Copy and use image[role="button"])', (el) => el.matches(':disabled'))).toBe(
        true,
      )
      await tap('[data-slot=modal] [aria-label="Back"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-browsing-images]', { hidden: true })
      await page.waitForFunction(() => document.activeElement?.textContent === 'Browse uploads')
      expect(await page.$eval('[aria-label="Upload image"] img', (el) => (el as HTMLImageElement).src)).toBe(original)
      expect(await html()).toBe(before)
    } catch (error) {
      await page.screenshot({ path: screenshotPath('uploads-touch-failure.png') })
      throw error
    }
  }, 45_000)
})
