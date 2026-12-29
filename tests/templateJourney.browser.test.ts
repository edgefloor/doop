import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, startServer, type Server } from './harness'

describe.skipIf(!findBrowserPath())('Template library', () => {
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

  it('lets another member adapt a historical version without sharing their canvas', async () => {
    const owner = await new Client(server).signUp('publisher@journey.test', 'Lea')
    const member = await new Client(server).signUp('editor@journey.test', 'Marin')
    const ws = (await (await owner.post('/api/workspaces', { name: 'Caravan Studio' })).json()).id
    await owner.post('/api/workspaces/' + ws + '/members', { email: 'editor@journey.test' })
    const source = await (await owner.post('/api/canvases', { name: 'Atlas', workspaceId: ws })).json()
    const canvas = '/api/canvases/' + source.id
    const sections = ['Trip planner', 'Booking'].map((name, i) => ({
      name,
      id: i ? 'page' + i : source.pages[0].id,
    }))
    expect((await owner.put(canvas + '/pages', { pages: sections, expectedPages: source.pages })).status).toBe(200)
    for (const section of sections) {
      for (const name of ['Itinerary', 'Invite', 'Offline']) {
        const response = await owner.post(canvas + '/frames', {
          name: section.name + ' · ' + name,
          pageId: section.id,
          width: 390,
          height: 844,
        })
        expect(response.status).toBe(200)
        if (section.name === 'Booking' && name === 'Offline') {
          const frame = await response.json()
          const html = '<main><h1>Lisbon to Porto</h1><p>Saved for offline use</p></main>'
          expect((await owner.patch('/api/frames/' + frame.id, { html })).status).toBe(200)
        }
      }
    }
    const query = '?workspaceId=' + ws
    const publish = '/api/tondo/templates' + query
    const body = {
      canvasId: source.id,
      visibility: 'organization',
      name: 'Atlas travel planner',
      category: 'Mobile app',
      tags: ['iOS', 'Travel', 'Prototyping'],
      description:
        'A shared itinerary for small groups, from the first saved place to the last postcard. Includes offline and empty states.',
      cover: null,
    }
    const first = await (await owner.post(publish, body)).json()
    expect(first.version).toBe(1)
    const page = await pages.open()
    expect((await owner.post(publish, { ...body, id: first.id, name: 'Caravan travel planner' })).status).toBe(200)
    await page
      .browserContext()
      .setCookie(...Array.from(member.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.setViewport({ width: 1366, height: 850 })
    const submit = '[role=dialog] button[type=submit]'
    const contents = '[role=dialog] input[type=search]'
    const clear = '::-p-aria(Clear[role="button"])'
    await page.goto(web.origin + '/templates' + query)
    await page.locator('input[type=search]').fill('Atlas invite')
    await page.waitForSelector('[data-slot=tile] ::-p-text(Trip planner · Invite)')
    await page.locator('[aria-label="Atlas travel planner"]').click()
    await page.waitForSelector(contents)
    expect(await page.$eval(contents, (el) => (el as HTMLInputElement).value)).toBe('invite')
    await page.locator('::-p-aria(Only matches[role="button"])').click()
    await page.waitForSelector('::-p-text(Frames 2/6)')
    await page.focus(contents)
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    await page.locator('::-p-aria(Select all[role="button"])').click()
    await page.locator(clear).click()
    expect(await page.$eval(submit, (el) => (el as HTMLButtonElement).disabled)).toBe(true)
    await page.locator(contents).fill('Offline')
    await page.locator('::-p-aria(Select shown[role="button"])').click()
    await page.locator('[role=dialog] input[required]').fill('My trip')
    const version = '[aria-label="Version"]'
    await page.locator(version).click()
    await page.locator('[role=option] ::-p-text(Latest)').click()
    await page.waitForSelector('::-p-text(Frames 6/6)')
    await page.locator(version).click()
    await page.locator('[role=option] ::-p-text(v1)').click()
    await page.waitForSelector('::-p-text(Frames 2/6)')
    await page.setViewport({ width: 375, height: 720 })
    await page.locator(contents).fill('Offline')
    expect(await page.$eval('[role=dialog]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    // Lose just the response, after the server has committed the copy.
    await page.evaluate(() => {
      const request = window.fetch
      window.fetch = async (...args) => {
        const response = await request(...args)
        if (response.ok && new URL(response.url).pathname.endsWith('/templates/instantiate')) {
          window.fetch = request
          throw new TypeError('Connection lost')
        }
        return response
      }
    })
    await page.locator(submit).click()
    await page.waitForSelector('::-p-text(Couldn’t confirm the copy)')
    expect(await page.$eval(submit, (button) => button.textContent)).toBe('Try again')
    expect(await page.$eval('[role=dialog]', (el) => el.scrollHeight <= el.clientHeight)).toBe(true)
    const copies = () => server.sql('SELECT canvas_id FROM tondo_template_copies WHERE ready')
    const committed = await copies()
    expect(committed).toHaveLength(1)
    // Toggling the first page changes both page and frame insertion order.
    await page.locator('[title="Trip planner · Offline"]').click()
    await page.waitForSelector('::-p-text(Frames 1/6)')
    await page.locator('[title="Trip planner · Offline"]').click()
    await page.waitForSelector('::-p-text(Frames 2/6)')
    await page.locator(submit).click()
    await page.waitForFunction(() => location.pathname.startsWith('/c/'))
    expect(await copies()).toEqual(committed)
    expect(new URL(page.url()).pathname).toBe('/c/' + committed[0]!.canvas_id)
    const path = '/api/canvases/' + new URL(page.url()).pathname.split('/').pop()
    const copy = await (await member.get(path)).json()
    expect(copy).toMatchObject({
      name: 'My trip',
      pages: [{ name: 'Trip planner' }, { name: 'Booking' }],
      frames: [{ name: 'Trip planner · Offline' }, { name: 'Booking · Offline' }],
    })
    expect((await owner.get(path)).status).toBe(403)
    expect(copy.frames[1].html).toContain('Lisbon to Porto')
    await page.waitForSelector('iframe[title="Trip planner · Offline"]')
    await page.goBack()
    await page.waitForSelector('[aria-label="Atlas travel planner"]')
    expect(await page.$eval('input[type=search]', (el) => el.value)).toBe('Atlas invite')
    await owner.patch('/api/workspaces/' + ws, { personalCanvases: 'off' })
    await page.locator('[aria-label="Atlas travel planner"]').click()
    await page.waitForSelector('[role=dialog] [role=alert]')
    await page.locator(contents).fill('Offline')
    expect(await page.$(submit)).toBeNull()
    await owner.patch('/api/workspaces/' + ws, { personalCanvases: 'allowed' })
    const context = page.browserContext()
    await context.deleteCookie(...(await context.cookies()))
    await context.setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(web.origin + '/?scope=ws:' + ws)
    await page.locator('[aria-label="Actions for Atlas"]').click()
    await page.locator('::-p-text(Save as template)').click()
    await page.waitForSelector(contents)
    await page.locator(contents).fill('Itinerary')
    await page.setViewport({ width: 1366, height: 900 })
    await page.locator('::-p-text(Clear shown)').click()
    await page.locator(submit).click()
    await page.waitForSelector('::-p-text(Template published)')
    const catalog = await (await owner.get(publish)).json()
    const saved = catalog.items.find((item: { name: string }) => item.name === 'Atlas')
    expect(saved.frames).toHaveLength(4)
    expect(saved.frames).not.toContain('Booking · Itinerary')
  }, 60000)
})
