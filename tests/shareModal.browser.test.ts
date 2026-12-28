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
const workspace = `${modal} [aria-label="Workspace this canvas lives in"]`

type Scenario = 'owner' | 'admin' | 'member' | 'locked' | 'offline' | 'folder'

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
        linkSharing: scenario === 'locked' ? 'off' : 'allowed',
      }
      let peopleFailed = false
      let workspaceFailed = false
      let linkFailed = false
      let inviteFailed = false
      const failure = () => Response.json({ error: 'Please retry' }, { status: 503 })
      window.fetch = async (input, init) => {
        const url = String(input)
        if (url === '/api/workspaces') {
          if (scenario === 'offline' && !workspaceFailed) {
            workspaceFailed = true
            return failure()
          }
          return Response.json({ workspaces: [team, { ...team, id: 'other', name: 'Archive', linkSharing: 'off' }] })
        }
        if (url === '/api/workspaces/w/folders')
          return Response.json({ folders: [{ id: 'f', name: 'Campaign', access: 'view' }] })
        if (url === '/api/canvases/c/members') {
          if (init?.method === 'POST') {
            if (!inviteFailed) {
              inviteFailed = true
              return failure()
            }
            return Response.json({ userId: 'new', name: 'Avery', owner: false, ...JSON.parse(String(init.body)) })
          }
          if (scenario === 'offline' && !peopleFailed) {
            peopleFailed = true
            return failure()
          }
          return Response.json([
            { userId: ownerId, name: 'Mia Chen', email: 'mia@northwind.test', owner: true },
            { userId: 'm', name: 'Mateo García', email: 'mateo@northwind.test', owner: false, role: 'view' },
            {
              userId: ownerId === 'u' ? 'c' : 'u',
              name: 'Clara',
              email: 'clara@northwind.test',
              owner: false,
              role: 'comment',
            },
          ])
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
    await page.waitForSelector(link)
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
      await page.locator('[role=menuitemradio]::-p-text(Can edit)').click()
      await expect.poll(() => page.$eval(member, (el) => el.textContent)).toBe('Can edit')
      await page.click(member)
      await page.locator('[role=menuitem]::-p-text(Remove Mateo García)').click()
      await page.waitForSelector(member, { hidden: true })
    } else {
      expect(await page.$(email)).toBeNull()
      expect(await page.$(member)).toBeNull()
      await page.click(`${modal} [aria-label^="What Clara"]`)
      await page.waitForSelector('[role=menuitem]::-p-text(Leave this canvas)')
      expect(await page.$('[role=menuitemradio]')).toBeNull()
    }
  })

  it('shows stronger link access beside a limited invite and existing grants on a phone', async () => {
    const page = await pages.open()
    await share(page, 'folder', true)
    await page.waitForSelector(member)
    const notices = () =>
      page.$$eval(
        '[data-slot=modal] [role=status]',
        (els) => els.filter((el) => el.textContent?.includes('link still allows editing')).length,
      )
    expect(await notices()).toBe(2)
    await page.click(`${modal} [aria-label="What the person you invite can do"]`)
    await page.locator('[role=option]::-p-text(Can comment)').click()
    expect(await notices()).toBe(3)
    expect(await page.$eval(modal, (dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
  })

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
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('Campaign')
    expect(await page.$eval(modal, (el) => el.textContent)).not.toContain('link still allows')
  })
})
