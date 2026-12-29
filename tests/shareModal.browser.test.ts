import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const modal = '[data-slot="modal"]'
const link = `${modal} button[aria-label^="What anyone with the link"]`
const copy = `${modal} button::-p-text(Copy link)`
const email = `${modal} input[type=email]`
const member = `${modal} button[aria-label^="What Mateo"]`
const editor = '[data-slot=popover-content]'
const choice = (role: string) => `${editor} [data-slot=segmented-item]::-p-text(${role})`
const save = `${editor} button::-p-text(Save)`
const remove = `${editor} button::-p-text(Remove)`
const workspace = `${modal} [aria-label="Workspace this canvas lives in"]`

type Scenario =
  | 'owner'
  | 'admin'
  | 'member'
  | 'locked'
  | 'offline'
  | 'folder'
  | 'overlap'
  | 'stale'
  | 'linkOnly'
  | 'legacy'
  | 'policyFailed'
  | 'policyConflict'
  | 'stalled'
  | 'lost'
  | 'unconfirmed'

async function share(page: Page, scenario: Scenario, phone = false) {
  const ownerId = scenario === 'admin' || scenario === 'member' ? 'a' : 'u'
  await page.setViewport(
    phone ? { width: 320, height: 568, isMobile: true, hasTouch: true } : { width: 1280, height: 800 },
  )
  await openCanvasPage(
    page,
    [canvasFrame({ id: 'board', name: 'Board', x: 0, y: 0, width: 300, height: 200 })],
    '?fixtureUserId=u',
    {
      ownerId,
      workspaceId: 'w',
      role: scenario === 'member' ? 'view' : 'edit',
      name: 'Winter_collection_without_breaks_'.repeat(3),
      ...(scenario === 'policyFailed' ? { folderId: 'f' } : {}),
      ...(scenario === 'folder' ? { folderId: 'f', linkAccess: 'edit', publishedAt: 123, category: 'website' } : {}),
    },
  )
  await page.evaluate(
    (scenario, ownerId) => {
      const original = window.fetch
      const team = {
        id: 'w',
        name: 'Northwind',
        role: scenario === 'admin' ? 'admin' : 'member',
        active: true,
        memberCount: 12,
        linkSharing: scenario === 'locked' || scenario === 'policyConflict' ? 'off' : 'allowed',
      }
      if (scenario === 'stalled' || scenario === 'unconfirmed') {
        const timeout = AbortSignal.timeout.bind(AbortSignal)
        AbortSignal.timeout = (ms) => timeout(Math.min(100, ms))
      }
      const stall = (signal?: AbortSignal | null) =>
        new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
      let peopleFailed = false
      let workspaceFailed = false
      let linkFailed = false
      let inviteFailed = false
      let invited: object | undefined
      let linkAccess = scenario === 'folder' || scenario === 'linkOnly' || scenario === 'policyFailed' ? 'edit' : 'none'
      let direct = 'view'
      let removed = false
      let moved = false
      let failedChange = false
      let failedRemoval = false
      let writes = 0
      const failure = () => Response.json({ error: 'Please retry' }, { status: 503 })
      window.fetch = async (input, init) => {
        const url = String(input)
        if (url === '/api/workspaces') {
          if ((scenario === 'offline' || scenario === 'policyFailed') && !workspaceFailed) {
            workspaceFailed = true
            return failure()
          }
          return Response.json({ workspaces: [team, { ...team, id: 'other', name: 'Archive', linkSharing: 'off' }] })
        }
        if (url === '/api/workspaces/w/folders')
          return Response.json({ folders: [{ id: 'f', name: 'Campaign', access: 'view' }] })
        if (url === '/api/canvases/c/members/m') {
          if (scenario === 'policyConflict' && !failedChange) {
            failedChange = true
            linkAccess = 'edit'
            return Response.json({}, { status: 403 })
          }
          if ((scenario === 'stalled' || scenario === 'unconfirmed') && !failedChange) {
            failedChange = true
            if (scenario === 'stalled') linkAccess = 'edit'
            return stall(init?.signal)
          }
          if (scenario === 'stale') {
            removed = true
            return Response.json({ error: 'not a collaborator' }, { status: 404 })
          }
          if (init?.method === 'PATCH') {
            if (scenario === 'overlap' && !failedChange) {
              failedChange = true
              return failure()
            }
            direct = JSON.parse(String(init.body)).role
          } else if (init?.method === 'DELETE') {
            if (scenario === 'overlap' && !failedRemoval) {
              failedRemoval = true
              return failure()
            }
            removed = true
          }
          if (scenario === 'lost') {
            if (removed) linkAccess = 'edit'
            sessionStorage.setItem('writes', String(++writes))
            throw new TypeError('Response lost after persistence')
          }
          return Response.json({ ok: true })
        }
        if (url === '/api/canvases/c/members' || url === '/api/canvases/c/members?access=1') {
          if (init?.method === 'POST') {
            if (!inviteFailed) {
              inviteFailed = true
              return failure()
            }
            invited = { userId: 'new', name: 'Avery', owner: false, inherited: null, ...JSON.parse(String(init.body)) }
            return Response.json(invited)
          }
          if (scenario === 'unconfirmed' && failedChange && !peopleFailed) {
            peopleFailed = true
            return stall(init?.signal)
          }
          if (scenario === 'legacy') return Response.json([])
          if (scenario === 'offline' && !peopleFailed) {
            peopleFailed = true
            return failure()
          }
          const inherited =
            scenario === 'overlap'
              ? { source: 'workspace', role: 'edit' }
              : (scenario === 'folder' || scenario === 'policyFailed') && !moved
                ? { source: 'folder', role: 'comment' }
                : null
          const mateo = {
            userId: 'm',
            name: 'Mateo García',
            email: 'mateo@northwind.test',
            owner: false,
            role: direct,
            inherited,
          }
          return Response.json({
            canManage: scenario !== 'linkOnly' && scenario !== 'member',
            linkAccess,
            members: [
              { userId: ownerId, name: 'Mia Chen', email: 'mia@northwind.test', owner: true },
              ...(removed ? [] : [mateo]),
              ...(invited ? [invited] : []),
              {
                userId: ownerId === 'u' ? 'c' : 'u',
                name: 'Clara',
                email: 'clara@northwind.test',
                owner: false,
                role: 'comment',
                inherited: null,
              },
            ],
          })
        }
        if (url === '/api/canvases/c/workspace' && init?.method === 'PUT') {
          moved = true
          linkAccess = 'none'
          return Response.json({ ok: true })
        }
        if (url === '/api/canvases/c' && init?.method === 'PATCH') {
          if (!linkFailed) {
            linkFailed = true
            return failure()
          }
          return Response.json({ ok: true })
        }
        return original(input, init)
      }
    },
    scenario,
    ownerId,
  )
  if (phone) await page.click('[data-slot="top-bar"] button[aria-label="Canvas actions"]')
  await page.locator((phone ? '[role="dialog"]' : '[data-slot="top-bar"]') + ' button::-p-text(Share)').click()
  await page.waitForSelector(modal)
}

describe.skipIf(!findBrowserPath())('canvas sharing', () => {
  const pages = pagePerTest()

  it('keeps copying in view on a phone and offers the selected canvas URL after clipboard denial', async () => {
    const page = await pages.open()
    await share(page, 'owner', true)
    await page.waitForSelector(member)
    expect(await page.$eval(modal, (dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
    expect(await page.$eval(copy, (el) => el.getBoundingClientRect().bottom < innerHeight)).toBe(true)
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => Promise.reject(new Error('Denied')) },
      }),
    )
    await page.click(copy)
    const field = `${modal} input[aria-label="Canvas link"]`
    await page.waitForSelector(field)
    expect(
      await page.$eval(field, (el) => {
        const input = el as HTMLInputElement
        return (
          document.activeElement === input &&
          input.value === location.origin + '/c/c' &&
          input.selectionStart === 0 &&
          input.selectionEnd === input.value.length
        )
      }),
    ).toBe(true)
    expect(await page.$eval(link, (el) => el.textContent)).toBe('Restricted')
  })

  it('copies the canvas URL without granting access when the workspace disables public links', async () => {
    const page = await pages.open()
    await share(page, 'locked')
    await page.waitForSelector(`${link}:disabled`)
    expect(await page.$(`${modal} input[type=checkbox]`)).toBeNull()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (url: string) => {
            sessionStorage.setItem('copied', url)
          },
        },
      })
    })
    await page.click(copy)
    await page.waitForSelector(modal, { hidden: true })
    expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe(new URL('/c/c', page.url()).href)
  })

  it('retries failed reads independently and retains the email and role after a failed invite', async () => {
    const page = await pages.open()
    await share(page, 'offline')
    await page.waitForSelector(`${modal} [role=alert] button`)
    await page.type(email, 'avery@northwind.test')
    expect(await page.$(link)).toBeNull()
    expect(await page.$(`${modal} input[type=checkbox]`)).toBeNull()
    expect(await page.$(`${modal} button[type=submit]:disabled`)).not.toBeNull()
    await page.click(`${modal} [role=alert] button`)
    await page.waitForSelector(`${modal} [role=alert]::-p-text(load the people)`)
    await page.click(`${modal} [role=alert] button`)
    await page.waitForSelector(member)
    await page.click(`${modal} [aria-label="What the person you invite can do"]`)
    await page.locator('[role=option]::-p-text(Can comment)').click()
    await page.focus(email)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} [role=alert]::-p-text(Please retry)`)
    expect(await page.$eval(email, (el) => (el as HTMLInputElement).value)).toBe('avery@northwind.test')
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} [aria-label="What Avery can do · Can comment"]`)
    expect(await page.$eval(email, (el) => (el as HTMLInputElement).value)).toBe('')
  })

  it('changes link access with the keyboard only after the save succeeds', async () => {
    const page = await pages.open()
    await share(page, 'owner')
    await page.waitForSelector(link)
    await page.focus(link)
    for (const result of ['Restricted', 'View']) {
      await page.keyboard.press('Enter')
      await page.waitForSelector('[role=menuitemradio]:focus')
      await page.keyboard.press('Home')
      await page.waitForSelector('[role=menuitemradio][aria-checked=true]:focus')
      await page.keyboard.press('ArrowDown')
      await page.waitForFunction(() =>
        document.querySelector('[role=menuitemradio]:focus')?.textContent?.startsWith('View'),
      )
      await page.keyboard.press('Enter')
      await page.waitForSelector('[role=menuitemradio]', { hidden: true })
      if (result === 'Restricted') await page.waitForSelector(`${modal} [role=alert]`)
      await expect.poll(() => page.$eval(link, (el) => el.textContent)).toBe(result)
      await page.waitForSelector(`${link}:focus`)
    }
    expect(await page.$(`${modal} [role=alert]`)).toBeNull()
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
  })

  it.each(['admin', 'member'] as const)('limits the %s to their own controls', async (scenario) => {
    const page = await pages.open()
    await share(page, scenario)
    await page.waitForSelector(`${modal} ::-p-text(Everyone in Northwind)`)
    expect(await page.$(link)).toBeNull()
    expect(await page.$(workspace)).toBeNull()
    expect(await page.$(`${modal} input[type=checkbox]`)).toBeNull()
    if (scenario === 'admin') {
      await page.waitForSelector(email)
      await page.click(member)
      await page.locator(choice('Edit')).click()
      await page.locator(save).click()
      await expect.poll(() => page.$eval(member, (el) => el.textContent)).toBe('Can edit')
      await page.click(member)
      await page.locator(choice('None')).click()
      await page.waitForSelector(`${editor} [role=status] ::-p-text(No access)`)
      await page.locator(remove).click()
      await page.waitForSelector(member, { hidden: true })
    } else {
      expect(await page.$(email)).toBeNull()
      expect(await page.$(member)).toBeNull()
      await page.click(`${modal} [aria-label^="What Clara"]`)
      await page.waitForSelector('[role=menuitem]::-p-text(Leave this canvas)')
      expect(await page.$('[role=menuitemradio]')).toBeNull()
    }
  })

  it('does not present an unverified link as restricted on a plain member response', async () => {
    const page = await pages.open()
    await share(page, 'legacy')
    await page.waitForSelector(`${modal} [role=alert] button`)
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('Restricted')
    expect(await page.$(link)).toBeNull()
    expect(await page.$(`${modal} button[type=submit]:disabled`)).not.toBeNull()
  })

  it('uses the current link and withholds management when the creator can only edit through it', async () => {
    const page = await pages.open()
    await share(page, 'linkOnly')
    await page.waitForSelector(`${modal} ::-p-text(Sign in to edit)`)
    expect(await page.$(link)).toBeNull()
    expect(await page.$(member)).toBeNull()
    expect(await page.$(email)).toBeNull()
    expect(await page.$(workspace)).toBeNull()
    expect(await page.$(`${modal} input[type=checkbox]`)).toBeNull()
  })

  it('separates direct access from the link and folder on a small phone', async () => {
    const page = await pages.open()
    await share(page, 'folder', true)
    await page.waitForSelector(`${member}[aria-label$="Can edit · via link"]`)
    await page.locator(member).click()
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(View)`)
    await page.waitForSelector(`${editor} ::-p-text(Folder)`)
    await page.waitForSelector(`${editor} ::-p-text(Can comment)`)
    await page.waitForSelector(`${editor} ::-p-text(Canvas link)`)
    await page.locator(choice('None')).click()
    await page.waitForSelector(`${editor} [role=status] ::-p-text(Can edit)`)
    expect(await page.$eval(remove, (button) => button.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
    expect(await page.$eval(editor, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await page.waitForSelector(`${member}:focus`)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(View)`)
    await page.keyboard.press('Escape')
    await page.waitForSelector(`${member}:focus`)
    await page.click(`${modal} [aria-label="What the person you invite can do"]`)
    await page.locator('[role=option]::-p-text(Can comment)').click()
    await page.waitForSelector(`${modal} [role=status]::-p-text(link still allows editing)`)
    expect(await page.$eval(modal, (dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
  })

  it('previews the remaining grant, keeps failed changes for retry and reopens with the saved role', async () => {
    const page = await pages.open()
    await share(page, 'overlap')
    const retry = `${editor} button::-p-text(Try again)`
    const open = async () => {
      await page.waitForSelector(`${member}[aria-label$="Can edit · via workspace"]`)
      await page.focus(member)
      await page.keyboard.press('Enter')
      await page.waitForSelector(editor)
    }
    await open()
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(View)`)
    await page.locator(choice('Comment')).click()
    await page.waitForSelector(`${editor} [role=status] ::-p-text(After saving)`)
    await page.waitForSelector(`${editor} [role=status] ::-p-text(Can edit)`)
    await page.locator(save).click()
    await page.waitForSelector(`${editor} [role=alert]`)
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(Comment)`)
    await page.locator(retry).click()
    await page.waitForSelector(`${modal} [role=status] ::-p-text(Direct access for Mateo García set to “Can comment”)`)
    await page.waitForSelector(`${member}:focus`)
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
    await page.locator('[data-slot="top-bar"] button::-p-text(Share)').click()
    await open()
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(Comment)`)
    await page.locator(choice('None')).click()
    await page.waitForSelector(`${editor} [role=status] ::-p-text(Can edit)`)
    await page.locator(remove).click()
    await page.waitForSelector(`${editor} [role=alert]`)
    expect(await page.$(member)).not.toBeNull()
    await page.locator(retry).click()
    await page.waitForSelector(`${modal} [role=status] ::-p-text(Direct access removed for Mateo García)`)
    await page.waitForSelector(`${modal} [role=status]:focus ::-p-text(Can edit · via workspace)`)
    expect(await page.$(member)).toBeNull()
  })

  it('refreshes a grant that disappeared without submitting an invitation or losing the email draft', async () => {
    const page = await pages.open()
    await share(page, 'stale')
    await page.type(email, 'devon@northwind.test')
    await page.locator(member).click()
    await page.locator(choice('Edit')).click()
    await page.locator(save).click()
    await page.locator(`${editor} button::-p-text(Refresh people)`).click()
    await page.waitForSelector(`${modal} button[aria-label^="What Clara"]`)
    expect(await page.$(member)).toBeNull()
    expect(await page.$eval(email, (el) => (el as HTMLInputElement).value)).toBe('devon@northwind.test')
  })

  it.each(['policyFailed', 'policyConflict'] as const)(
    'uses the effective link through %s for the preview and removal receipt',
    async (scenario) => {
      const page = await pages.open()
      await share(page, scenario, scenario === 'policyFailed')
      if (scenario === 'policyConflict') {
        await page.waitForSelector(`${link}:disabled`)
        await page.locator(member).click()
        await page.locator(choice('Edit')).click()
        await page.locator(save).click()
        await page.locator(`${editor} button::-p-text(Refresh people)`).click()
      } else {
        await page.waitForSelector(`${modal} [role=alert] button`)
      }
      await page.waitForSelector(member)
      expect(await page.$eval(member, (el) => el.getAttribute('aria-label'))).toContain('Can edit · via link')
      expect(await page.$eval(modal, (el) => el.textContent)).toContain('Sign in to edit')
      expect(await page.$(link)).toBeNull()
      await page.locator(member).click()
      await page.locator(choice('None')).click()
      await page.waitForSelector(`${editor} [role=status] ::-p-text(Can edit)`)
      await page.locator(remove).click()
      await page.waitForSelector(`${modal} [role=status] ::-p-text(Can edit · via link)`)
      expect(await page.$(member)).toBeNull()
    },
  )

  it('bounds a stalled save, refreshes the link and keeps the unsaved role for retry', async () => {
    const page = await pages.open()
    await share(page, 'stalled')
    await page.locator(member).click()
    await page.locator(choice('Comment')).click()
    await page.locator(save).click()
    await page.waitForSelector(`${editor} [role=alert]`, { timeout: 3000 })
    await page.waitForSelector(`${editor} [role=status] ::-p-text(Can edit)`)
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(Comment)`)
    await page.locator(`${editor} button::-p-text(Try again)`).click()
    await page.waitForSelector(`${modal} [role=status] ::-p-text(Direct access for Mateo García set to “Can comment”)`)
  })

  it('checks a lost response after persistence for both a role change and removal', async () => {
    const page = await pages.open()
    await share(page, 'lost')
    await page.locator(member).click()
    await page.locator(choice('Comment')).click()
    await page.locator(save).click()
    await page.waitForSelector(
      `${modal} [role=status] ::-p-text(Direct access for Mateo García set to “Can comment”)`,
      { timeout: 3000 },
    )
    await page.locator(member).click()
    await page.waitForSelector(`${editor} [data-state=on]::-p-text(Comment)`)
    await page.locator(choice('None')).click()
    await page.locator(remove).click()
    await page.waitForSelector(`${modal} [role=status] ::-p-text(Can edit · via link)`)
    expect(await page.$(member)).toBeNull()
    expect(await page.evaluate(() => sessionStorage.getItem('writes'))).toBe('2')
  })

  it('withholds stale grants if both removal and its confirmation stall, then lets the owner reload', async () => {
    const page = await pages.open()
    await share(page, 'unconfirmed', true)
    await page.locator(member).click()
    await page.locator(choice('None')).click()
    await page.locator(remove).click()
    await page.waitForSelector(`${modal} [role=alert]::-p-text(confirm)`, { timeout: 3000 })
    expect(await page.$(member)).toBeNull()
    expect(await page.$(editor)).toBeNull()
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('Direct access removed')
    await page.waitForSelector(`${modal} [role=alert] button:focus::-p-text(Refresh people)`)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${member}[aria-label$="Can view"]`)
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
  })

  it('keeps confirmed Community listing changes when Share closes before the response', async () => {
    const page = await pages.open()
    await share(page, 'owner')
    await page.evaluate(() => {
      const original = window.fetch
      window.fetch = async (input, init) => {
        if (String(input) !== '/api/canvases/c/publish') return original(input, init)
        await new Promise<void>((resolve) =>
          window.addEventListener('release-listing', () => resolve(), { once: true }),
        )
        return Response.json(
          init?.method === 'PUT' ? { publishedAt: 123, ...JSON.parse(String(init.body)) } : { ok: true },
        )
      }
    })
    const checkbox = `${modal} input[type=checkbox]`
    for (const published of [true, false]) {
      await page.locator(`${modal} label:has(input[type=checkbox])`).click()
      await page.waitForSelector(`${checkbox}:disabled`)
      await page.keyboard.press('Escape')
      await page.waitForSelector(modal, { hidden: true })
      await page.evaluate(() => window.dispatchEvent(new Event('release-listing')))
      await page.locator('[data-slot="top-bar"] button::-p-text(Share)').click()
      await page.waitForSelector(`${checkbox}:enabled`)
      expect(await page.$eval(checkbox, (el) => (el as HTMLInputElement).checked)).toBe(published)
      expect(!!(await page.$(`${modal} textarea`))).toBe(published)
    }
  })

  it.each([
    { first: 'DELETE', status: 200, next: 'PUT' },
    { first: 'PUT', status: 200, next: 'DELETE' },
    { first: 'DELETE', status: 403, next: 'DELETE' },
  ])(
    'blocks a second listing write after reopening Share until $first ($status) settles',
    async ({ first, status, next }) => {
      const page = await pages.open()
      const phone = first === 'PUT'
      await share(page, 'folder', phone)
      await page.evaluate((reject) => {
        const original = window.fetch
        const methods: string[] = []
        window.fetch = async (input, init) => {
          if (String(input) !== '/api/canvases/c/publish') return original(input, init)
          methods.push(String(init?.method))
          sessionStorage.setItem('listingWrites', methods.join(','))
          if (methods.length === 1) {
            await new Promise<void>((resolve) =>
              window.addEventListener('release-listing', () => resolve(), { once: true }),
            )
            if (reject) return Response.json({ error: 'Rejected' }, { status: 403 })
          }
          return Response.json(
            init?.method === 'PUT' ? { publishedAt: 456, ...JSON.parse(String(init.body)) } : { ok: true },
          )
        }
      }, status === 403)
      const checkbox = `${modal} input[type=checkbox]`
      const toggle = `${modal} label:has(input[type=checkbox])`
      const description = `${modal} textarea`
      const writes = () => page.evaluate(() => sessionStorage.getItem('listingWrites'))
      await page.waitForSelector(`${checkbox}:checked:enabled`)
      if (first === 'PUT') {
        await page.type(description, 'Autumn lookbook')
        await page.locator(`${modal} [data-slot=toggle-chip]::-p-text(Mobile)`).click()
        await page.locator(`${modal} button::-p-text(Update listing)`).click()
      } else await page.locator(toggle).click()
      await page.waitForSelector(`${checkbox}:disabled`)
      await page.keyboard.press('Escape')
      await page.waitForSelector(modal, { hidden: true })
      if (phone) await page.click('[data-slot="top-bar"] button[aria-label="Canvas actions"]')
      await page.locator((phone ? '[role="dialog"]' : '[data-slot="top-bar"]') + ' button::-p-text(Share)').click()
      await page.waitForSelector(member)
      await page.waitForSelector(`${checkbox}:disabled`)
      await page.waitForSelector(`${description}:disabled`)
      await page.waitForSelector(`${workspace}:disabled`)
      expect(await page.$(`${modal} [data-slot=toggle-chip]:enabled`)).toBeNull()
      await page.waitForSelector(`${toggle} [role=status]::-p-text(Saving)`)
      await page.locator(toggle).click()
      expect(await writes()).toBe(first)
      await page.evaluate(() => window.dispatchEvent(new Event('release-listing')))
      await page.waitForSelector(`${checkbox}:enabled`)
      await page.waitForSelector(`${workspace}:enabled`)
      expect(await page.$eval(checkbox, (el) => (el as HTMLInputElement).checked)).toBe(next === 'DELETE')
      if (first === 'PUT') {
        expect(await page.$eval(description, (el) => (el as HTMLTextAreaElement).value)).toBe('Autumn lookbook')
        await page.waitForSelector(`${modal} [data-slot=toggle-chip][data-state=on]::-p-text(Mobile)`)
        expect(await page.$(`${modal} button::-p-text(Update listing)`)).toBeNull()
      }
      await page.locator(toggle).click()
      await page.waitForSelector(`${checkbox}:enabled${next === 'PUT' ? ':checked' : ':not(:checked)'}`)
      expect(await writes()).toBe(`${first},${next}`)
    },
  )

  it('clears the old folder, public link and gallery when moving to a locked workspace', async () => {
    const page = await pages.open()
    await share(page, 'folder')
    await page.waitForSelector(`${modal} ::-p-text(In Campaign)`)
    await page.click(workspace)
    await page.locator('[role=option]::-p-text(Archive)').click()
    await page.waitForSelector(`${link}:disabled`)
    expect(await page.$eval(link, (el) => el.textContent)).toBe('Restricted')
    expect(await page.$(`${modal} input[type=checkbox]`)).toBeNull()
    expect(await page.$eval(workspace, (el) => el.textContent)).toBe('Archive')
    await page.waitForSelector(`${member}[aria-label$="Can view"]`)
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('Campaign')
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('link still allows')
  })
})
