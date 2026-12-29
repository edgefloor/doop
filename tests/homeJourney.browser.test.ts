import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, startServer, type Server } from './harness'
import type { CanvasMeta } from '../shared/types'

describe.skipIf(!findBrowserPath())('Home creation and return', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  beforeAll(async () => {
    server = await startServer({ RESIDENT_TASK_LIMIT: '0' })
    web = await serveBuilt({
      '/api': { target: server.base },
      '/i/': { target: server.base },
      '/ws': { target: 'ws://localhost:' + server.port, ws: true },
    })
  }, 60000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })

  async function canvases(user: Client): Promise<CanvasMeta[]> {
    return (await user.get('/api/canvases')).json()
  }

  async function enter(user: Client) {
    const page = await pages.open()
    const context = page.browserContext()
    await context.deleteCookie(...(await context.cookies()))
    await context.setCookie(...Array.from(user.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(web.origin)
    await page.evaluate(() => localStorage.clear())
    return page
  }

  it('creates real editable artwork by touch on an empty account without a model', async () => {
    const user = await new Client(server).signUp('fresh@journey.test', 'Issa')
    for (const c of await canvases(user)) await user.delete('/api/canvases/' + c.id)
    const page = await enter(user)
    await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
    await page.reload()
    const card = 'button:has(iframe[title="Forma"])'
    await page.waitForSelector(card)
    expect(await page.$eval('[data-slot=dash-content]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const lagoon = '[aria-label="Forma palette"] [aria-label="Lagoon"]'
    const original = await page.$eval('iframe[title="Forma"]', (el) => (el as HTMLIFrameElement).srcdoc)
    await page.tap(lagoon)
    await page.waitForSelector(lagoon + '[data-state="on"]')
    const preview = await page.$eval('iframe[title="Forma"]', (el) => (el as HTMLIFrameElement).srcdoc)
    expect(preview).not.toEqual(original)
    await page.tap(card)
    await page.waitForSelector('iframe[title="Festival site"]')
    const [canvas] = await canvases(user)
    expect(canvas).toMatchObject({ name: 'Forma', frameCount: 1 })
    const path = '/api/canvases/' + canvas!.id
    const frame = (await (await user.get(path)).json()).frames[0]
    expect(frame.html).toContain('<h1>Forma</h1>')
    expect(frame.html).toBe(preview)
    const edit = '::-p-aria(Edit headline[role="button"])'
    await page.waitForSelector(edit)
    await page.tap(edit)
    const documentFrame = await (await page.waitForSelector('iframe[title="Festival site"]'))!.contentFrame()
    await documentFrame!.waitForFunction(() => getSelection()?.toString() === 'Forma')
    await page.keyboard.type('Lumen')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await (await user.get(path)).json()).frames[0].html).toContain('Lumen')
    await page.setViewport({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('iframe[title="Festival site"]')
    await page.waitForFunction(() => document.querySelector('iframe')!.getBoundingClientRect().width > 400)
    expect(await page.$(edit)).toBeNull()
  })

  it('takes the invitation to the gallery, keeping a keyboard choice through creation', async () => {
    const user = await new Client(server).signUp('invite@journey.test', 'Cami')
    const [welcome] = await canvases(user)
    const page = await enter(user)
    await page.setViewport({ width: 720, height: 360, isMobile: true, hasTouch: true })
    await page.goto(web.origin + '/c/' + welcome!.id)
    const more = await page.waitForSelector('::-p-aria(More designs[role="button"])')
    // Even in landscape both actions must be reachable past the bottom toolbar.
    const reachable = await page.$$eval('[data-frame-box] button', (buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
    )
    expect(reachable).toEqual([true, true])
    await more!.focus()
    await page.keyboard.press('Enter')
    const original = '[aria-label="Fieldwork palette"] [aria-label="Original"]'
    await page.waitForSelector(original)
    await page.focus(original)
    await page.keyboard.press('ArrowLeft')
    await page.waitForSelector('[aria-label="Fieldwork palette"] [aria-label="Dusk"]:focus')
    await page.keyboard.press('Space')
    await page.waitForSelector('[aria-label="Fieldwork palette"] [aria-label="Dusk"][data-state="on"]')
    const journal = 'iframe[title="Fieldwork"]'
    const preview = await page.$eval(journal, (el) => (el as HTMLIFrameElement).srcdoc)
    await page.focus('button:has(' + journal + ')')
    await page.keyboard.press('Enter')
    await page.waitForSelector('iframe[title="Travel journal"]')
    const listing = await canvases(user)
    expect(listing).toHaveLength(2)
    const id = listing.find((canvas) => canvas.name === 'Fieldwork')!.id
    const saved = await (await user.get('/api/canvases/' + id)).json()
    expect(saved.frames[0].html).toBe(preview)
    expect(saved.frames[0].demo).toBeFalsy()
    await page.waitForSelector('::-p-aria(Edit headline[role="button"])')
    expect(await page.$('[aria-label="Resize Agents panel"]')).toBeNull()
  })

  it('sends the ordered agent mentions from Home to the newly created canvas', async () => {
    const user = await new Client(server).signUp('team@journey.test', 'Lea')
    const page = await enter(user)
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.url().endsWith('/api/agent-allowance')) {
        void request.respond({
          contentType: 'application/json',
          body: JSON.stringify({ byoModel: true, used: 0, limit: 0 }),
        })
      } else void request.continue()
    })
    await page.reload()
    await page.locator('::-p-aria(Ask Orbit[role="button"])').click()
    await page.waitForSelector('[aria-label="Send"]')
    await page.locator('textarea').fill('@orbit design a menu, @copy tighten it, @polish check spacing')
    const sent = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/cards'))
    await page.keyboard.press('Enter')
    expect(JSON.parse((await sent).postData()!).agents).toEqual(['doop', 'copy', 'polish'])
  })

  it('keeps an unconnected brief through setup without making an empty canvas', async () => {
    const user = await new Client(server).signUp('brief@journey.test', 'Mora')
    const page = await enter(user)
    await page.reload()
    await page.locator('::-p-aria(Ask Orbit[role="button"])').click()
    await page.waitForSelector('::-p-text(Connect a model)')
    await page.locator('textarea').fill('Posters for the night market')
    await page.keyboard.press('Enter')
    expect(await page.$('[aria-label="Send"]')).toBeNull()
    await page.locator('::-p-aria(Connect a model[role="button"])').click()
    await page.waitForSelector('[role=tab][aria-selected=true] ::-p-text(Orbit)')
    await page.goBack()
    await page.waitForSelector('textarea')
    expect(await page.$eval('textarea', (el) => el.value.trim())).toBe('Posters for the night market')
    expect(await canvases(user)).toHaveLength(1)
  })

  it('retries a failed frame on the same canvas in the selected folder and respects read-only access', async () => {
    const owner = await new Client(server).signUp('studio@journey.test', 'Clara')
    const guest = await new Client(server).signUp('member@journey.test', 'Ken')
    const workspace = (await (await owner.post('/api/workspaces', { name: 'North' })).json()).id
    const root = '/api/workspaces/' + workspace
    await owner.post(root + '/members', { email: 'member@journey.test' })
    const folder = (await (await owner.post(root + '/folders', { name: 'Annual report' })).json()).id
    const url = web.origin + '/?scope=ws:' + workspace + '/' + folder
    const page = await enter(owner)
    await page.setRequestInterception(true)
    let failures = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/frames') && !failures++) {
        void request.respond({ status: 503, contentType: 'application/json', body: '{}' })
      } else void request.continue()
    })
    await page.goto(url)
    await page.locator('button:has(iframe[title="Pulse"])').click()
    await page.locator('[role="dialog"] button ::-p-text(Try again)').click()
    await page.waitForSelector('iframe[title="Analytics dashboard"]')
    expect((await canvases(owner)).filter((c) => c.folderId === folder)).toMatchObject([
      { name: 'Pulse', frameCount: 1, workspaceId: workspace },
    ])
    await owner.patch(root + '/folders/' + folder, { access: 'view' })
    const viewer = await enter(guest)
    await viewer.goto(url)
    await viewer.waitForSelector('::-p-text(You can view this folder)')
    expect(await viewer.$('[aria-label="New canvas options"]')).toBeNull()
    await viewer.keyboard.down('Control')
    await viewer.keyboard.press('/')
    await viewer.keyboard.up('Control')
    expect(await viewer.$('[data-slot=home-hero]')).toBeNull()
  })

  it('recovers a failed list without offering removed or trashed canvases in Recent', async () => {
    const user = await new Client(server).signUp('retry@journey.test', 'Cora')
    const [existing] = await canvases(user)
    const trashed = (await (await user.post('/api/canvases', { name: 'Old work' })).json()).id
    const page = await enter(user)
    await page.evaluate(
      ({ ownerId, id, hidden }) => {
        localStorage.setItem('tondo.recent.' + ownerId, JSON.stringify(['removed', hidden, id]))
        localStorage.setItem('tondo.trash.' + ownerId, JSON.stringify([hidden]))
      },
      { ownerId: existing!.ownerId, id: existing!.id, hidden: trashed },
    )
    await page.setRequestInterception(true)
    let offline = true
    page.on('request', (request) => {
      // A stream opening causes an automatic list refresh. Keep that channel
      // offline too, so only pressing Retry can restore the results.
      if (request.url().endsWith('/api/me/events')) {
        void request.respond({ status: 204 })
      } else if (offline && request.url().endsWith('/api/canvases')) {
        void request.respond({ status: 503, contentType: 'application/json', body: '{}' })
      } else void request.continue()
    })
    await page.reload()
    await page.waitForSelector('[role=alert] button')
    expect(await page.$('button:has(iframe[title=Forma])')).toBeNull()
    offline = false
    await page.locator('[role=alert] button').click()
    await page.locator('::-p-aria(Recent[role="button"])').click()
    await page.waitForSelector('[role=menuitem]')
    expect(await page.$$eval('[role=menuitem]', (items) => items.map((item) => item.textContent))).toEqual([
      expect.stringContaining(existing!.name),
    ])
  })

  it('returns to the same item and opens it from Recent after a reload', async () => {
    const user = await new Client(server).signUp('return@journey.test', 'Lin')
    const target = (await (await user.post('/api/canvases', { name: 'Brochure' })).json()).id
    for (let i = 0; i < 13; i++) await user.post('/api/canvases', { name: 'Archive ' + i })
    const page = await enter(user)
    await page.setViewport({ width: 960, height: 540 })
    await page.reload()
    await page.locator('[aria-label="List view"]').click()
    const item = '[data-home-id="' + target + '"]'
    await page.waitForSelector('[aria-label="List view"][data-state="on"]')
    const y = await page.$eval(item, (el) => {
      el.scrollIntoView({ block: 'center' })
      return el.getBoundingClientRect().top
    })
    await page.focus(item)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-title-input]')
    await page.goBack()
    await page.waitForSelector(item + ':focus')
    expect(await page.$eval(item, (el) => el.getBoundingClientRect().top)).toBeCloseTo(y, 0)
    await page.reload()
    await page.locator('::-p-aria(Recent[role="button"])').click()
    await page.locator('[role=menuitem] ::-p-text(Brochure)').click()
    await page.waitForSelector('[data-title-input]')
    expect(new URL(page.url()).pathname).toBe('/c/' + target)
  })
})
