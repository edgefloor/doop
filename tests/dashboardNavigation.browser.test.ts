import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { PROMPT_BOX_STORAGE_KEY } from '../src/lib/homePreferences'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, startServer, type Server } from './harness'

describe.skipIf(!findBrowserPath())('dashboard navigation', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  let owner: Client
  let page: Page
  let workspaceId: string
  let folderId: string
  let canvasId: string

  beforeAll(async () => {
    const email = 'navigation@test.dev'
    server = await startServer({ ADMIN_EMAILS: email })
    web = await serveBuilt({
      '/api': { target: server.base },
      '/i/': { target: server.base },
      '/ws': { target: `ws://localhost:${server.port}`, ws: true },
    })
    owner = await new Client(server).signUp(email, 'Tester')
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    workspaceId = (await (await owner.post('/api/workspaces', { name: 'Studio' })).json()).id
    folderId = (await (await owner.post(`/api/workspaces/${workspaceId}/folders`, { name: 'Marketing' })).json()).id
    canvasId = (await (await owner.post('/api/canvases', { name: 'Launch', workspaceId, folderId })).json()).id
  }, 60_000)

  afterAll(async () => {
    await server?.stop()
    await web?.close()
  })

  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1280, height: 900 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
  })

  const click = (name: string) => page.locator(`::-p-aria(${name}[role="button"])`).click()
  const active = (name: string) => page.waitForSelector(`button[aria-current="page"] ::-p-text(${name})`)
  const param = (name: string) => new URL(page.url()).searchParams.get(name)

  it('fits a compact phone, searches directly and remembers the chosen view', async () => {
    await page.setViewport({ width: 320, height: 600, isMobile: true, hasTouch: true })
    await page.goto(web.origin)
    await page.waitForSelector('[data-slot="tile"]')
    expect(await page.$eval('h1', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await click('Search canvases')
    await page.waitForSelector('[role="combobox"]:focus')
    await page.keyboard.type('Launch')
    await page.waitForSelector('[role="option"] ::-p-text(Launch)')
    expect(
      await page.$eval('[role="combobox"]', (el) => {
        const active = document.getElementById(el.getAttribute('aria-activedescendant')!)
        return active?.getAttribute('aria-selected')
      }),
    ).toBe('true')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await page.locator('[aria-label="List view"]').click()
    await page.reload()
    await page.waitForSelector('[aria-label="List view"][data-state="on"]')
    await page.locator('[aria-label="Grid view"]').click()
    await click('Pin to sidebar · Launch')
    await click('Unpin from sidebar · Launch')
    await click('Show sidebar')
    await page.waitForSelector('[role="dialog"] [aria-label="Workspaces"]')
    expect(
      await page.$eval('[role="dialog"]', (drawer) => {
        const account = Array.from(drawer.querySelectorAll('button')).find((b) => b.textContent?.includes('Tester'))!
        return account.getBoundingClientRect().bottom <= drawer.getBoundingClientRect().bottom
      }),
    ).toBe(true)
  })

  it('keeps the folder path readable and makes the whole preview open the canvas', async () => {
    await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
    await page.goto(web.origin + `/?scope=ws:${workspaceId}/${folderId}`)
    await page.waitForSelector('nav h2 ::-p-text(Marketing)')
    expect(await page.$eval('nav h2', (el) => el.clientWidth >= el.scrollWidth)).toBe(true)
    const preview = '[data-slot="tile-cover"]'
    await page.waitForSelector(preview)
    expect(
      await page.$eval(preview, (el) => {
        const r = el.getBoundingClientRect()
        const pin = el.closest('[data-slot="tile"]')!.querySelector('button[aria-label^="Pin"]')!
        return pin.getBoundingClientRect().top >= r.bottom
      }),
    ).toBe(true)
    await page.tap(preview)
    await page.waitForSelector('[data-title-input]')
    expect(new URL(page.url()).pathname).toBe(`/c/${canvasId}`)
    expect(await page.$eval('[data-title-input]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })

  it('reaches both ends of workspace navigation on a small phone', async () => {
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true })
    await page.goto(web.origin + '/w/' + workspaceId)
    await click('People')
    await page.locator('::-p-aria(Settings[role="menuitemradio"])').click()
    await page.waitForSelector('[data-slot="menu-button"] ::-p-text(Settings)')
    expect(await page.$eval('[data-slot="dash-content"]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await click('Settings')
    await page.locator('::-p-aria(People[role="menuitemradio"])').click()
    await page.waitForSelector('[data-slot="menu-button"] ::-p-text(People)')
  })

  it('opens the floating workspace drawer on phones and closes it after navigation', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
    await page.goto(web.origin)
    await page.waitForSelector('[data-slot="tile"]')
    expect(await page.$eval('h1', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await click('Show sidebar')
    await page.waitForSelector('[role="dialog"] [aria-label="Workspaces"]')
    const drawer = await page.$eval('[role="dialog"]', (el) => el.getBoundingClientRect().bottom)
    expect(drawer).toBeLessThan(844)
    await click('Owned by me')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    expect(param('scope')).toBe('mine')
  })

  it('fits the account menu inside the phone drawer without upstream links or an inactive plan', async () => {
    await page.setViewport({ width: 400, height: 710, isMobile: true, hasTouch: true })
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }])
    await page.goto(web.origin)
    await click('Show sidebar')
    await page.locator('[role="dialog"] button ::-p-text(Tester)').click()
    await page.waitForSelector('[role="menu"]')
    const bounds = await page.evaluate(async () => {
      const menu = document.querySelector('[role="menu"]')!
      await Promise.all(menu.getAnimations().map((anim) => anim.finished))
      const drawer = document.querySelector('[role="dialog"]')!.getBoundingClientRect()
      const box = menu.getBoundingClientRect()
      return { inside: box.left >= drawer.left && box.right <= drawer.right, text: menu.textContent }
    })
    expect(bounds.inside).toBe(true)
    expect(bounds.text).toContain('Settings')
    expect(bounds.text).not.toMatch(/Tondo|Get desktop app|Free plan/i)
  })

  it('restores full height on Done even when Safari reports a stale keyboard size', async () => {
    await page.setViewport({ width: 400, height: 710, isMobile: true, hasTouch: true })
    await page.goto(web.origin + '/c/' + canvasId)
    await page.waitForSelector('input[data-title-input]')
    await page.tap('input[data-title-input]')
    const bounds = await page.evaluate(() => {
      const title = document.querySelector<HTMLInputElement>('input[data-title-input]')!
      const viewport = window.visualViewport!
      const snapshot = () => ({
        app: document.querySelector('#root')!.getBoundingClientRect().height,
        stage: document.querySelector('.canvas-paper')!.getBoundingClientRect().height,
        tools: Array.from(document.querySelectorAll('[data-canvas-tools]')).filter((el) => el.getClientRects().length)
          .length,
      })
      const font = getComputedStyle(title).fontSize
      Object.defineProperty(viewport, 'height', { value: 375, configurable: true })
      viewport.dispatchEvent(new Event('resize'))
      const editing = snapshot()
      title.blur()
      const done = snapshot()
      viewport.dispatchEvent(new Event('scroll'))
      return { font, editing, done, afterScroll: snapshot() }
    })
    expect(bounds.font).toBe('16px')
    expect(bounds.editing).toEqual({ app: 375, stage: 710, tools: 0 })
    expect(bounds.done).toEqual({ app: 710, stage: 710, tools: 2 })
    expect(bounds.afterScroll).toEqual(bounds.done)
  })

  it('keeps the floating rail compact and opens personal settings from its footer', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
    await page.goto(web.origin)
    await page.waitForSelector('[data-slot="tile"]')
    const bounds = await page.$eval('[data-slot="dash-sidebar"]', (el) => {
      const rail = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return {
        x: rail.left,
        y: rail.top,
        bottom: innerHeight - rail.bottom,
        width: rail.width,
        radius: style.borderTopLeftRadius,
        padding: style.paddingLeft,
        gap: document.querySelector('h1')!.getBoundingClientRect().left - rail.right,
      }
    })
    expect(bounds).toEqual({ x: 10, y: 10, bottom: 10, width: 244, radius: '20px', padding: '12px', gap: 24 })
    await click('Settings')
    await active('General')
    expect(new URL(page.url()).pathname).toBe('/settings')
  })

  it('keeps AI connections and setup actions within a short, narrow window', async () => {
    await page.setViewport({ width: 320, height: 360, hasTouch: true })
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }])
    await page.goto(web.origin + '/connections')
    await page.waitForSelector('[role="tablist"]')
    expect(await page.$eval('[data-slot="dash-content"]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await click('Connect Codex')
    await page.waitForSelector('[role="dialog"] [data-slot="modal-actions"]')
    const bounds = await page.$eval('[role="dialog"]', (dialog) => {
      const actions = dialog.querySelector('[data-slot="modal-actions"]')!.getBoundingClientRect()
      const steps = dialog.querySelector('[data-slot="steps"]')!.parentElement!
      return {
        fits: actions.left >= 0 && actions.right <= innerWidth && actions.bottom <= innerHeight,
        scrollable: steps.clientHeight > 0 && steps.scrollHeight > steps.clientHeight,
        wraps: steps.scrollWidth <= steps.clientWidth,
      }
    })
    expect(bounds).toEqual({ fits: true, scrollable: true, wraps: true })
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
  })

  it('opens AI connections from Settings and preserves legacy desktop canvas returns', async () => {
    await page.goto(web.origin + '/settings')
    await click('AI connections')
    await active('AI connections')
    expect(new URL(page.url()).pathname).toBe('/connections')
    await click('Connect Codex')
    await page.waitForSelector('[role="dialog"] ::-p-text(Use Tondo to list my canvases)')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await page.goBack()
    await active('General')

    await page.goto(web.origin + '/settings?pane=keys&from=' + encodeURIComponent('/c/' + canvasId))
    await page.waitForSelector('input[aria-label="Agent key name"]')
    expect(new URL(page.url()).pathname).toBe('/connections')
    expect(param('section')).toBe('keys')
    await page.locator('input[aria-label="Agent key name"]').fill('Build service')
    await click('Create key')
    await page.waitForSelector('.ph-no-capture [data-slot="code-block"]')
    await page.locator('::-p-aria(Orbit[role="tab"])').click()
    await page.waitForSelector('[role="tab"][aria-selected="true"] ::-p-text(Orbit)')
    expect(param('section')).toBe('orbit')
    await page.goBack()
    await page.waitForSelector('button[aria-label="Revoke Build service"]')
    expect(await page.$('[data-slot="code-block"]')).toBeNull()
    await click('Revoke Build service')
    await page.locator('[role="alertdialog"] button ::-p-text(Revoke key)').click()
    await page.waitForSelector('button[aria-label="Revoke Build service"]', { hidden: true })
    await click('Back to canvas')
    await page.waitForFunction((id) => location.pathname === '/c/' + id, {}, canvasId)
  })

  it('opens AI connections from the phone drawer and fits setup inside the viewport', async () => {
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true })
    await page.goto(web.origin)
    await click('Show sidebar')
    await click('AI connections')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await page.waitForSelector('h1 ::-p-text(AI connections)')
    expect(await page.$eval('[data-slot="dash-content"]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await click('Connect Codex')
    await page.waitForSelector('[role="dialog"] [data-slot="code-block"]')
    expect(
      await page.$eval('[role="dialog"]', (el) => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
      }),
    ).toBe(true)
  })

  it('keeps Trash reversible across reloads and confirms permanent deletion separately', async () => {
    await page.goto(web.origin)
    const action = async (label: string) => {
      await click('Actions for Launch')
      await page.locator('[role="menuitem"] ::-p-text(' + label + ')').click()
    }
    await action('Pin to sidebar')
    await page.waitForSelector('[data-slot="dash-sidebar"] button ::-p-text(Launch)')
    await action('Move to Trash')
    await page.waitForSelector('button ::-p-text(Launch)', { hidden: true })
    await click('Trash')
    await active('Trash')
    expect(param('scope')).toBe('trash')
    await page.reload()
    await action('Delete permanently')
    await page.waitForSelector('[role="alertdialog"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="alertdialog"]', { hidden: true })
    await page.locator('[aria-label="List view"]').click()
    await action('Restore')
    await page.waitForSelector('::-p-text(Trash is empty)')
    await page.locator('[data-slot="dash-sidebar"] button ::-p-text(All canvases)').click()
    await page.waitForSelector('[data-slot="dash-sidebar"] button ::-p-text(Launch)')
    await action('Unpin from sidebar')
  })

  it('undoes a keyboard removal and cancels a stale deletion when a second tab restores', async () => {
    await page.goto(web.origin)
    const item = '[data-home-id="' + canvasId + '"]'
    const trigger = 'button[aria-label="Actions for Launch"]'
    await page.waitForSelector(trigger)
    await page.focus(trigger)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role=menuitem]:focus')
    await page.keyboard.press('End')
    await page.waitForSelector('[role=menuitem][aria-label="Move to Trash"]:focus')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-slot=toast-action]:focus')
    expect(await page.$(item)).toBeNull()
    await page.keyboard.press('Enter')
    await page.waitForSelector(item + ':focus')

    await click('Actions for Launch')
    await page.locator('[role="menuitem"] ::-p-text(Move to Trash)').click()
    await click('Trash')
    await click('Actions for Launch')
    await page.locator('[role="menuitem"] ::-p-text(Delete permanently)').click()
    const dialog = '[role="alertdialog"]'
    await page.waitForSelector(dialog)
    const warning = await page.$eval(dialog, (el) => el.textContent)
    expect(warning).toContain('Studio / Marketing')
    expect(warning).toContain('for everyone')
    const second = await page.browserContext().newPage()
    try {
      await second.goto(page.url())
      await second.locator('::-p-aria(Restore[role="button"])').click()
      await page.waitForSelector(dialog, { hidden: true })
      await page.waitForSelector('::-p-text(Trash is empty)')
    } finally {
      await second.close()
    }
    await page.reload()
    await page.waitForSelector('::-p-text(Trash is empty)')
    expect((await owner.get('/api/canvases/' + canvasId)).ok).toBe(true)
  })

  async function trashFromHome(name: string) {
    await click('Actions for ' + name)
    await page.locator('[role=menuitem] ::-p-text(Move to Trash)').click()
    await click('Trash')
  }

  async function reviewDeletion(name: string) {
    await click('Actions for ' + name)
    await page.locator('[role=menuitem] ::-p-text(Delete permanently)').click()
    await page.waitForSelector('[role=alertdialog]')
  }

  const confirmDeletion = () => page.locator('[role=alertdialog] button ::-p-text(Delete permanently)').click()

  it('requires a new Trash confirmation after a collaborator adds work', async () => {
    const email = 'revision@test.dev'
    const editor = await new Client(server).signUp(email, 'Editor')
    const name = 'Shared proof'
    const { id } = await (await owner.post('/api/canvases', { name })).json()
    const path = '/api/canvases/' + id
    expect((await owner.post(path + '/members', { email, role: 'edit' })).ok).toBe(true)
    await page.goto(web.origin)
    await trashFromHome(name)
    await reviewDeletion(name)
    const addition = await editor.post(path + '/frames', { name: 'New artwork', html: '<main>New artwork</main>' })
    expect(addition.ok).toBe(true)
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.request().method() === 'DELETE' && new URL(res.url()).pathname === path),
      confirmDeletion(),
    ])
    expect(response.status()).toBe(409)
    await page.waitForSelector('[data-slot=toast] ::-p-text(This canvas changed)')
    await page.waitForSelector('[role=alertdialog]', { hidden: true })
    await page.waitForSelector('[data-home-id="' + id + '"] ::-p-text(1 frame)')
    expect((await (await editor.get(path)).json()).frames).toMatchObject([{ name: 'New artwork' }])
    await reviewDeletion(name)
    await confirmDeletion()
    await page.waitForSelector('[data-home-id="' + id + '"]', { hidden: true })
    expect((await owner.get(path)).status).toBe(404)
  })

  it('removes Restore from another open Trash tab after permanent deletion', async () => {
    const name = 'Archived proof'
    const { id } = await (await owner.post('/api/canvases', { name })).json()
    await page.goto(web.origin)
    await trashFromHome(name)
    await reviewDeletion(name)
    const second = await page.browserContext().newPage()
    try {
      await second.goto(page.url())
      const item = '[data-home-id="' + id + '"]'
      await second.waitForSelector(item)
      await page.bringToFront()
      await confirmDeletion()
      await page.waitForSelector(item, { hidden: true })
      await second.bringToFront()
      await second.waitForSelector(item, { hidden: true, timeout: 5000 })
      expect(await second.$('[aria-describedby="trash-' + id + '"]')).toBeNull()
    } finally {
      await second.close()
    }
  })

  it('rechecks Restore when the deletion refresh in another tab is delayed', async () => {
    const name = 'Missing proof'
    const { id, ownerId } = await (await owner.post('/api/canvases', { name })).json()
    await page.goto(web.origin)
    await trashFromHome(name)
    await reviewDeletion(name)
    const second = await page.browserContext().newPage()
    try {
      await second.setViewport({ width: 1280, height: 900 })
      await second.goto(page.url())
      const item = '[data-home-id="' + id + '"]'
      await second.waitForSelector(item)
      // Keep just the next list request pending, as on a slow connection.
      await second.setRequestInterception(true)
      let held = false
      second.on('request', (request) => {
        if (!held && new URL(request.url()).pathname === '/api/canvases') {
          held = true
          return
        }
        void request.continue()
      })
      await page.bringToFront()
      await confirmDeletion()
      await page.waitForSelector(item, { hidden: true })
      await expect.poll(() => held).toBe(true)
      await second.bringToFront()
      await second.locator('::-p-aria(Restore[role="button"])').click()
      await second.waitForSelector('[data-slot=toast]')
      expect(await second.$('[data-slot=toast-action]')).toBeNull()
      expect(
        await second.evaluate((key) => JSON.parse(localStorage.getItem(key)!), 'tondo.trash.' + ownerId),
      ).toContain(id)
      await second.waitForSelector(item, { hidden: true })
      await second.waitForSelector('[data-slot=toast] ::-p-text(This canvas was deleted)')
    } finally {
      await second.close()
    }
  })

  it('completes Restore from a newer listing when the first request stalls', async () => {
    const name = 'Layout proof'
    const { id, ownerId } = await (await owner.post('/api/canvases', { name })).json()
    const folders = '/api/workspaces/' + workspaceId + '/folders'
    const folder = await (await owner.post(folders, { name: 'Cards' })).json()
    try {
      await page.goto(web.origin)
      await trashFromHome(name)
      const item = '[data-home-id="' + id + '"]'
      await page.waitForSelector(item)
      await page.setRequestInterception(true)
      let held = false
      page.on('request', (request) => {
        if (!held && new URL(request.url()).pathname === '/api/canvases') {
          held = true
          return
        }
        void request.continue()
      })
      await page.locator(item + ' + div ::-p-aria(Restore[role="button"])').click()
      await expect.poll(() => held).toBe(true)
      expect((await owner.patch(folders + '/' + folder.id, { name: 'Cards revised' })).ok).toBe(true)
      await page.waitForSelector(item, { hidden: true, timeout: 5000 })
      expect(
        await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), 'tondo.trash.' + ownerId),
      ).not.toContain(id)
    } finally {
      await owner.delete('/api/canvases/' + id)
      await owner.delete(folders + '/' + folder.id)
    }
  })

  it('refreshes Trash search and deletion details immediately after a folder rename', async () => {
    const folders = '/api/workspaces/' + workspaceId + '/folders'
    const folder = await (await owner.post(folders, { name: 'Preflight' })).json()
    const name = 'Print proof'
    const { id } = await (await owner.post('/api/canvases', { name, workspaceId, folderId: folder.id })).json()
    try {
      await page.goto(web.origin + '/?scope=ws:' + workspaceId + '/' + folder.id)
      await click('Actions for ' + name)
      await page.locator('[role=menuitem] ::-p-text(Move to Trash)').click()
      await click('Actions for the folder Preflight')
      await page.locator('[role=menuitem] ::-p-text(Rename)').click()
      await page.locator('input[aria-label="Folder name"]').fill('Bindery')
      await page.keyboard.press('Enter')
      await page.waitForSelector('nav h2 ::-p-text(Bindery)')
      await click('Trash')
      await page.locator('input[aria-label="Search Trash"]').fill('Bindery')
      await page.waitForSelector('[data-home-id="' + id + '"] ::-p-text(Bindery)', { timeout: 5000 })
      await reviewDeletion(name)
      expect(await page.$eval('[role=alertdialog]', (el) => el.textContent)).toContain('Studio / Bindery')
      expect((await owner.patch(folders + '/' + folder.id, { name: 'Bindery Annex' })).ok).toBe(true)
      await page.waitForSelector('[role=alertdialog]', { hidden: true })
      await page.waitForSelector('[data-home-id="' + id + '"] ::-p-text(Bindery Annex)')
    } finally {
      await owner.delete('/api/canvases/' + id)
      await owner.delete(folders + '/' + folder.id)
    }
  })

  it('carries a keyboard search into local Trash, distinguishes folders and restores the right duplicate by touch', async () => {
    const other = await (await owner.post('/api/canvases', { name: 'Launch', workspaceId })).json()
    try {
      await page.goto(web.origin)
      await page.waitForSelector('[data-home-id="' + canvasId + '"]')
      const key = 'tondo.trash.' + other.ownerId
      await page.evaluate((key, ids) => localStorage.setItem(key, JSON.stringify(ids)), key, [other.id, canvasId])
      await page.reload()
      await page.waitForSelector('button[aria-label^="Search canvases ("]')
      await page.keyboard.down('Control')
      await page.keyboard.press('k')
      await page.keyboard.up('Control')
      await page.waitForSelector('[role=combobox]:focus')
      await page.keyboard.type('Launch')
      await page.waitForSelector('[role=dialog] button ::-p-text(View in Trash)')
      expect(await page.$('[role=option]')).toBeNull()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      const field = 'input[aria-label="Search Trash"]'
      await page.waitForSelector(field + ':focus')
      expect(await page.$eval(field, (el) => (el as HTMLInputElement).value)).toBe('Launch')
      expect(await page.$$eval('[data-home-id]', (els) => els.map((el) => el.getAttribute('data-home-id')))).toEqual([
        canvasId,
        other.id,
      ])
      await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
      await page.waitForSelector(field)
      await page.tap('[aria-label="List view"]')
      await page.locator(field).fill('launch marketing')
      await page.waitForSelector('[data-home-id="' + other.id + '"]', { hidden: true })
      expect(await page.$eval('[data-slot=dash-content]', (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.tap('::-p-aria(Restore[role="button"])')
      await page.waitForSelector('[data-slot=toast-action]')
      expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key)).toEqual([other.id])
      await page.tap('[data-slot=toast-action]')
      await page.waitForSelector('[data-title-input]')
      expect(new URL(page.url()).pathname).toBe('/c/' + canvasId)
    } finally {
      await owner.delete('/api/canvases/' + other.id)
    }
  })

  it('explains temporary changes and keeps the canvas recoverable after a failed delete', async () => {
    const item = '[data-home-id="' + canvasId + '"]'
    await page.evaluateOnNewDocument(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('tondo.trash.')) throw new DOMException('No space', 'QuotaExceededError')
        write.call(this, key, value)
      }
    })
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.method() === 'DELETE' && new URL(request.url()).pathname === '/api/canvases/' + canvasId)
        void request.respond({ status: 503, contentType: 'application/json', body: '{}' })
      else void request.continue()
    })
    await page.setViewport({ width: 375, height: 760, isMobile: true, hasTouch: true })
    await page.goto(web.origin)
    await click('Actions for Launch')
    const hide = '[role=menuitem][aria-label="Move to Trash"]'
    await page.waitForSelector(hide)
    expect(
      await page.$eval(hide, async (item) => {
        const menu = item.closest('[role=menu]')!
        await Promise.all(menu.getAnimations().map((anim) => anim.finished))
        const box = item.getBoundingClientRect()
        const bounds = menu.getBoundingClientRect()
        return box.bottom <= bounds.bottom && bounds.bottom <= innerHeight && bounds.left >= 0
      }),
    ).toBe(true)
    await page.tap(hide)
    await page.waitForSelector('[data-slot=toast] ::-p-text(Only until this page reloads)')
    await click('Show sidebar')
    await click('Trash')
    await click('Actions for Launch')
    await page.locator('[role="menuitem"] ::-p-text(Delete permanently)').click()
    await page.locator('[role=alertdialog] button ::-p-text(Delete permanently)').click()
    await page.waitForSelector('[data-slot=toast] ::-p-text(Couldn’t delete the canvas)')
    await page.waitForSelector(item)
    await page.setViewport({ width: 1280, height: 900 })
    await page.reload()
    await page.waitForSelector('::-p-text(Trash is empty)')
    await page.locator('[data-slot="dash-sidebar"] button ::-p-text(All canvases)').click()
    await page.waitForSelector(item)
  })

  it('keeps shared Trash local to the recipient and drops a revoked canvas from the open view', async () => {
    const email = 'trash-recipient@test.dev'
    const sender = await new Client(server).signUp('trash-owner@test.dev', 'Sender')
    const recipient = await new Client(server).signUp(email, 'Recipient')
    for (const user of [sender, recipient]) await user.put('/api/me/onboarding', { role: null, intent: null })
    const { id } = await (await sender.post('/api/canvases', { name: 'Shared sketch' })).json()
    const canvasPath = '/api/canvases/' + id
    const members = canvasPath + '/members'
    const invite = await sender.post(members, { email, role: 'view' })
    expect(invite.ok).toBe(true)
    const { userId } = await invite.json()
    const item = `[data-home-id="${id}"]`
    const trashKey = 'tondo.trash.' + userId
    const trashIds = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), trashKey)
    const deletes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'DELETE' && new URL(request.url()).pathname === canvasPath) deletes.push(request.url())
    })

    // Change the session while keeping the same browser's local preferences.
    async function enter(user: Client, scope: string) {
      const context = page.browserContext()
      await context.deleteCookie(...(await context.cookies()))
      await context.setCookie(...Array.from(user.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
      await page.goto(web.origin + '/?scope=' + scope)
      await page.waitForSelector(item)
    }

    async function moveToTrash() {
      await click('Actions for Shared sketch')
      await page.waitForSelector('[role="menuitem"] ::-p-text(Move to Trash)')
      expect(await page.$('::-p-aria(Delete permanently)')).toBeNull()
      await page.locator('::-p-aria(Move to Trash[role="menuitem"])').click()
      await page.waitForSelector(item, { hidden: true })
      await click('Trash')
      await active('Trash')
      await page.waitForSelector(item)
    }

    await enter(recipient, 'shared')
    await moveToTrash()
    expect(await trashIds()).toEqual([id])
    await enter(sender, 'mine')
    await active('Owned by me')
    await enter(recipient, 'trash')
    await active('Trash')
    await page.waitForSelector('::-p-aria(Restore[role="button"])')
    expect(await page.$('::-p-aria(Delete permanently)')).toBeNull()
    if (await page.$('::-p-aria(Actions for Shared sketch[role="button"])')) {
      await click('Actions for Shared sketch')
      await page.waitForSelector('[role="menu"]')
      expect(await page.$('::-p-aria(Delete permanently)')).toBeNull()
      await page.keyboard.press('Escape')
      await page.waitForSelector('[role="menu"]', { hidden: true })
    }
    await click('Restore')
    await page.waitForSelector(item, { hidden: true })
    expect(await trashIds()).toEqual([])
    await click('Shared with me')
    await page.waitForSelector(item)

    await moveToTrash()
    expect((await sender.delete(members + '/' + userId)).ok).toBe(true)
    await page.waitForSelector(item, { hidden: true })
    await active('Trash')
    expect(deletes).toEqual([])
    expect((await sender.get(canvasPath)).ok).toBe(true)
  })

  async function openWithOrbitClosed() {
    await page.evaluateOnNewDocument((key) => localStorage.removeItem(key), PROMPT_BOX_STORAGE_KEY)
    await page.goto(web.origin)
    const trigger = await page.waitForSelector('::-p-aria(Ask Orbit[role="button"])')
    expect(await trigger!.$('canvas[aria-hidden="true"]')).not.toBeNull()
  }

  it('focuses the home composer when Ask Orbit is pressed on desktop', async () => {
    await openWithOrbitClosed()
    await click('Ask Orbit')
    await page.waitForSelector('textarea[aria-label="Ask Orbit what to design"]:focus')
  })

  it('reveals Orbit on a phone without stealing focus or resizing the page for a pinch', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await openWithOrbitClosed()
    await page.tap('::-p-aria(Ask Orbit[role="button"])')
    const field = 'textarea[aria-label="Ask Orbit what to design"]'
    await page.waitForSelector(field)
    expect(await page.$eval(field, (el) => document.activeElement === el)).toBe(false)
    expect(await page.$eval(field, (el) => getComputedStyle(el).fontSize)).toBe('16px')
    // Without a model, the footer offers setup in the same card.
    await page.waitForSelector('::-p-aria(Connect a model[role="button"])')
    const footer = await page.$eval('[data-slot="home-hero"]', (hero) => {
      const row = Array.from(hero.querySelectorAll('button')).find((el) => el.innerText === 'Connect a model')!
      const box = row.getBoundingClientRect()
      const composer = hero.querySelector('textarea')!.parentElement!.getBoundingClientRect()
      return {
        joined: box.left >= composer.left && box.right <= composer.right && box.bottom <= composer.bottom,
        fits: row.scrollWidth <= row.clientWidth,
      }
    })
    expect(footer).toEqual({ joined: true, fits: true })
    await page.tap(field)
    await page.waitForSelector(field + ':focus')
    // Model Safari's visual-only keyboard resize without changing the layout viewport.
    const sizes = await page.evaluate(() => {
      const viewport = window.visualViewport!
      const height = (pixels: number, scale: number) => {
        Object.defineProperties(viewport, {
          height: { value: pixels, configurable: true },
          scale: { value: scale, configurable: true },
        })
        viewport.dispatchEvent(new Event('resize'))
        return document.querySelector('[data-slot="dash-layout"]')!.getBoundingClientRect().height
      }
      return [height(410, 1), height(205, 2), height(innerHeight, 1)]
    })
    expect(sizes).toEqual([410, 410, 844])
  })

  it('sizes canvas search for the keyboard and keeps its field at a readable size', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(web.origin)
    await click('Show sidebar')
    await page.locator('[role="dialog"] button[aria-label^="Search canvases"]').click()
    await page.waitForSelector('input[aria-label="Search canvases"]:focus')
    const bounds = await page.evaluate(async () => {
      const field = document.activeElement!
      const modal = field.closest('[data-slot="modal"]')!
      await Promise.all(modal.getAnimations().map((anim) => anim.finished))
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { value: 310, configurable: true },
        offsetTop: { value: 40, configurable: true },
      })
      viewport.dispatchEvent(new Event('resize'))
      const { top, bottom } = modal.getBoundingClientRect()
      return { font: getComputedStyle(field).fontSize, top, bottom, center: Math.round((top + bottom) / 2) }
    })
    expect(bounds.font).toBe('16px')
    expect(bounds.center).toBe(195)
    expect(bounds.top).toBeGreaterThanOrEqual(40)
    expect(bounds.bottom).toBeLessThanOrEqual(350)
  })

  it('keeps the editor composer inside the visible part of a phone screen', async () => {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(web.origin + '/c/' + canvasId)
    await page.waitForSelector('button[aria-label^="Agents"]')
    await page.tap('button[aria-label^="Agents"]')
    const field = 'textarea[aria-label="Ask Orbit"]'
    await page.waitForSelector(field)
    await page.locator(field).click()
    expect(await page.$eval(field, (el) => getComputedStyle(el).fontSize)).toBe('16px')
    const bounds = await page.evaluate(async () => {
      const viewport = window.visualViewport!
      const sheet = document.querySelector('[data-slot="sheet-content"]')!
      await Promise.all(sheet.getAnimations().map((anim) => anim.finished))
      const resize = (height: number, offsetTop: number) => {
        Object.defineProperties(viewport, {
          height: { value: height, configurable: true },
          offsetTop: { value: offsetTop, configurable: true },
        })
        viewport.dispatchEvent(new Event('resize'))
        return Math.round(sheet.getBoundingClientRect().bottom)
      }
      return [resize(400, 0), resize(400, 60), resize(innerHeight, 0)]
    })
    expect(bounds).toEqual([400, 460, 844])
  })

  it('pins real canvas previews in the floating rail and remembers them across reloads', async () => {
    await page.goto(web.origin)
    await click('Actions for Launch')
    await page.locator('[role="menuitem"] ::-p-text(Pin to sidebar)').click()
    const pinned = '[data-slot="dash-sidebar"] button ::-p-text(Launch)'
    await page.waitForSelector(pinned)
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
    await page.reload()
    await page.waitForSelector(pinned)
    await click('Actions for Launch')
    await page.locator('[role="menuitem"] ::-p-text(Unpin from sidebar)').click()
    await page.waitForSelector(pinned, { hidden: true })
  })

  it('returns from a canvas to its folder, including after reload and Forward', async () => {
    await page.goto(web.origin)
    await click('Workspaces')
    await page.locator('[role="menuitem"] ::-p-text(Studio)').click()
    await click('Marketing')
    await page.locator('button ::-p-text(Launch)').click()
    await page.waitForSelector('[data-page-id]')
    await click('Ask Orbit')
    await page.waitForSelector('textarea[aria-label="Ask Orbit"]')
    expect(new URL(page.url()).pathname).toBe(`/c/${canvasId}`)
    await page.goBack()
    await page.waitForSelector('nav h2')
    expect(param('scope')).toBe(`ws:${workspaceId}/${folderId}`)
    await page.reload()
    await page.waitForSelector('nav h2')
    await page.goBack()
    await active('All canvases')
    expect(param('scope')).toBe(`ws:${workspaceId}`)
    await page.goForward()
    await page.waitForSelector('nav h2')
  })

  it('opens a newly created folder and keeps it selected', async () => {
    await page.goto(web.origin + `/?scope=ws:${workspaceId}`)
    await page.waitForSelector('::-p-text(Marketing)')
    await click('New folder')
    await page.locator('input[aria-label="Folder name"]').fill('Design')
    await page.keyboard.press('Enter')
    await page.waitForSelector('nav h2 ::-p-text(Design)')
    expect(param('scope')).toMatch(`ws:${workspaceId}/`)
  })

  it('opens a newly created workspace without replaying the dialog on Back', async () => {
    await page.goto(web.origin + '/?workspace=new')
    await page.locator('input[aria-label="Workspace name"]').fill('New studio')
    await page.keyboard.press('Enter')
    await page.waitForSelector('h1 ::-p-text(New studio)')
    expect(param('scope')).toMatch(/^ws:/)
    await page.goBack()
    expect(new URL(page.url()).search).toBe('')
  })

  it('keeps Billing after checkout without repeating the checkout on reload', async () => {
    await page.goto(web.origin + `/w/${workspaceId}?checkout=canceled&session_id=once&from=rail#top`)
    await active('Plan & billing')
    expect(page.url()).toContain('?from=rail&pane=billing#top')
    await page.reload()
    await active('Plan & billing')
  })

  it('replaces a stale folder link without losing the workspace or trapping Back', async () => {
    await page.goto(web.origin + '/settings')
    await page.goto(web.origin + `/?scope=ws:${workspaceId}/missing`)
    await active('All canvases')
    expect(param('scope')).toBe(`ws:${workspaceId}`)
    await page.goBack()
    await active('General')
  })

  it.each([
    ['/settings?pane=fonts&from=%2Fc%2Fabc#top', 'Fonts', 'Appearance', 'appearance'],
    ['/admin', 'Canvases', 'Sign-in', 'signin'],
    ['/w/', 'People', 'Fonts', 'fonts'],
  ])('keeps the active pane on %s', async (path, first, next, value) => {
    await page.goto(web.origin + (path === '/w/' ? path + workspaceId : path))
    await active(first)
    await click(next)
    await active(next)
    expect(param('pane')).toBe(value)
    if (path.startsWith('/settings')) expect(page.url()).toContain('from=%2Fc%2Fabc#top')
    await click(next)
    await page.reload()
    await active(next)
    await page.goBack()
    await active(first)
  })

  it('publishes from the dashboard and opens a private template copy at phone width', async () => {
    const source = await (await owner.post('/api/canvases', { name: 'Course starter' })).json()
    await owner.post('/api/canvases/' + source.id + '/frames', { name: 'Welcome', html: '<main>Exercise</main>' })
    await page.goto(web.origin)
    await click('Actions for Course starter')
    await page.locator('[role="menuitem"] ::-p-text(Save as template)').click()
    await click('Use Welcome as cover')
    await page.waitForSelector('[role="dialog"] img[src^="data:image/jpeg;base64,"]')
    await click('Publish template')
    await click('View templates')
    await active('Templates')
    expect(new URL(page.url()).pathname).toBe('/templates')
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.waitForSelector('[aria-label="Search templates"]')
    await page.waitForSelector('[data-slot="tile"] img[src^="data:image/jpeg;base64,"]')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await click('Course starter')
    await page.waitForSelector('[role="dialog"] form')
    expect(await page.$eval('[role="dialog"]', (node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await click('Create private copy')
    await page.waitForSelector('input[data-title-input]')
    const copy = new URL(page.url()).pathname.split('/')[2]
    expect(copy).toBeTruthy()
    expect(copy).not.toBe(source.id)
    const canvas = await (await owner.get('/api/canvases/' + copy)).json()
    expect(canvas.frames).toMatchObject([{ name: 'Welcome' }])
  }, 30000)
})
