import type { Page } from 'puppeteer-core'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { nextFrames, pagePerTest, waitForFrameZoom } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const frame = {
  ...canvasFrame({ id: 'flyer', name: 'Flyer', x: 0, y: 0, width: 480, height: 640 }),
  html: '<h1>Saturday</h1>',
  updatedAt: 30,
}
const peer = { html: '<h1>Sunday</h1>', width: 520, updatedAt: 40, updatedBy: 'Mira' }
const original = '<h1>Thursday</h1>'
const restore = '::-p-aria(Restore…[role="button"])'
const confirm = '::-p-aria(Restore this version[role="button"])'
const current = '[role="dialog"] iframe[title="Current"]'
const picked = '[role="dialog"] iframe[title="v1"]'

async function reviewEarlierVersion(page: Page, conflict = false) {
  await page.setViewport({ width: 1400, height: 900 })
  await openCanvasPage(page, [frame])
  const restores = await page.evaluateHandle(
    (frame, peer, original, conflict) => {
      const fetch = window.fetch
      const restores: { path: string; method?: string; body: unknown }[] = []
      const base = `/api/frames/${frame.id}/versions`
      const versions = [
        { id: 'friday', savedAt: 20, html: '<h1>Friday</h1>' },
        { id: 'thursday', savedAt: 10, html: original },
      ].map((version) => ({
        ...version,
        frameId: frame.id,
        canvasId: frame.canvasId,
        width: frame.width,
        height: frame.height,
        savedBy: 'Sam',
        htmlBytes: version.html.length,
      }))
      window.fetch = async (input, init) => {
        const path = String(input)
        if (path === base) return Response.json(versions.map(({ html: _html, ...info }) => info))
        if (path.startsWith(base + '/') && path.endsWith('/restore')) {
          restores.push({ path, method: init?.method, body: JSON.parse(String(init?.body)) })
          if (conflict && restores.length === 1) return Response.json({ frame: { ...frame, ...peer } }, { status: 409 })
          return Response.json({ frame: { ...frame, html: original, updatedAt: 50 }, replaced: { ...frame, ...peer } })
        }
        const version = versions.find((v) => path === `${base}/${v.id}`)
        return version ? Response.json(version) : fetch(input, init)
      }
      return restores
    },
    frame,
    peer,
    original,
    conflict,
  )
  await waitForFrameZoom(page, 1)
  await page.click('[data-frame-title]', { button: 'right' })
  await page.locator('::-p-aria(Version history…[role="menuitem"])').click()
  await page.locator('[role="listbox"] [role="option"]::-p-text(v1)').click()
  await page.waitForSelector(picked)
  expect(await page.$eval(picked, (el) => el.getAttribute('srcdoc'))).toContain(original)
  return restores
}

describe.skipIf(!findBrowserPath())('frame history recovery', () => {
  const pages = pagePerTest()

  it('checks the store at confirmation and restores the chosen version only after reviewing a peer edit', async () => {
    const page = await pages.open()
    const restores = await reviewEarlierVersion(page)
    await page.locator(restore).click()
    const action = await page.waitForSelector(confirm)
    // Keep the edit and the click in one task so React cannot refresh the dialog's props in between.
    await action!.evaluate((button, peer) => {
      if (!(button instanceof HTMLButtonElement)) throw new Error('Expected the restore action')
      window.canvasPageHarness.patchFrame('flyer', peer)
      button.click()
    }, peer)
    await page.waitForSelector('[role="alertdialog"]', { hidden: true })
    expect(await restores.jsonValue()).toEqual([])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe(peer.html)
    await page.waitForSelector('[role="dialog"] [role="alert"]')
    await page.waitForSelector(current)
    expect(await page.$eval(current, (el) => el.getAttribute('srcdoc'))).toContain(peer.html)
    expect(await page.$eval(picked, (el) => el.getAttribute('srcdoc'))).toContain(original)

    await page.locator(restore).click()
    await page.waitForSelector('::-p-aria([name="Restore v1?"][role="alertdialog"])')
    expect(await restores.jsonValue()).toEqual([])
    await page.locator(confirm).click()
    await page.waitForSelector('[role="dialog"] [role="listbox"]', { hidden: true })
    expect(await restores.jsonValue()).toMatchObject([
      {
        path: '/api/frames/flyer/versions/thursday/restore',
        method: 'POST',
        body: { expectedUpdatedAt: peer.updatedAt },
      },
    ])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe(original)
  })

  it('shows the 409 winner before a room event, then uses its version and preserves it for undo', async () => {
    const page = await pages.open()
    const restores = await reviewEarlierVersion(page, true)
    await page.locator(restore).click()
    await page.locator(confirm).click()
    await page.waitForSelector('[role="dialog"] [role="alert"]')
    await page.waitForSelector(current)
    expect(await page.$eval(current, (el) => el.getAttribute('srcdoc'))).toContain(peer.html)
    expect(await page.$eval(picked, (el) => el.getAttribute('srcdoc'))).toContain(original)
    expect(await restores.jsonValue()).toMatchObject([{ body: { expectedUpdatedAt: frame.updatedAt } }])
    await page.locator(restore).click()
    await page.locator(confirm).click()
    await page.waitForSelector('[role="dialog"] [role="listbox"]', { hidden: true })
    expect(await restores.jsonValue()).toMatchObject([{}, { body: { expectedUpdatedAt: peer.updatedAt } }])
    const undo = await page.evaluateHandle((frame) => {
      const fetch = window.fetch
      const patches: unknown[] = []
      window.fetch = async (input, init) => {
        if (String(input) !== '/api/frames/flyer' || init?.method !== 'PATCH') return fetch(input, init)
        const patch = JSON.parse(String(init.body))
        patches.push(patch)
        return Response.json({ ...frame, ...patch, updatedAt: 60 })
      }
      return patches
    }, frame)
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    await expect
      .poll(() => undo.jsonValue())
      .toMatchObject([{ html: peer.html, width: peer.width, height: frame.height, expectedUpdatedAt: 50 }])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe(peer.html)
  })

  it('does not retry Undo over a peer revision learned only from a 409', async () => {
    const page = await pages.open()
    await reviewEarlierVersion(page)
    await page.locator(restore).click()
    await page.locator(confirm).click()
    await page.waitForSelector('[role="dialog"] [role="listbox"]', { hidden: true })

    const winner = { ...frame, updatedAt: 60, updatedBy: 'Kim', html: '<h1>Monday</h1>' }
    const writes = await page.evaluateHandle((winner) => {
      const fetch = window.fetch
      const versions: number[] = []
      window.fetch = async (input, init) => {
        if (String(input) !== '/api/frames/flyer' || init?.method !== 'PATCH') return fetch(input, init)
        const patch = JSON.parse(String(init.body))
        versions.push(patch.expectedUpdatedAt)
        // No room message. A retry against revision 60 would now succeed.
        return patch.expectedUpdatedAt === winner.updatedAt
          ? Response.json({ ...winner, ...patch, updatedAt: 70 })
          : Response.json({ frame: winner }, { status: 409 })
      }
      return versions
    }, winner)
    const undo = async () => {
      await page.keyboard.down('Control')
      await page.keyboard.press('z')
      await page.keyboard.up('Control')
      await nextFrames(page)
    }
    await undo()
    await page.waitForFunction((html) => window.canvasPageHarness.frameHtml('flyer') === html, {}, winner.html)
    await undo()
    expect(await writes.jsonValue()).toEqual([50])
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe(winner.html)
  })

  it('leaves a newer room edit in place when the restore response arrives late', async () => {
    const page = await pages.open()
    const restores = await reviewEarlierVersion(page)
    await page.evaluate(() => {
      const fetch = window.fetch
      window.fetch = async (input, init) => {
        const response = await fetch(input, init)
        if (String(input).endsWith('/thursday/restore'))
          window.canvasPageHarness.patchFrame('flyer', { html: '<h1>Monday</h1>', updatedAt: 60 })
        return response
      }
    })
    await page.locator(restore).click()
    await page.locator(confirm).click()
    await page.waitForSelector('[role="dialog"] [role="listbox"]', { hidden: true })
    expect(await restores.jsonValue()).toHaveLength(1)
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('flyer'))).toBe('<h1>Monday</h1>')
  })

  it('keeps comparison available as the frame is locked and the editor becomes a viewer', async () => {
    const page = await pages.open()
    const restores = await reviewEarlierVersion(page)
    expect(await page.$eval(restore, (el) => el.matches(':enabled'))).toBe(true)
    await page.evaluate(() => window.canvasPageHarness.patchFrame('flyer', { locked: true }))
    await expect.poll(() => page.$eval(restore, (el) => el.matches(':disabled'))).toBe(true)
    await page.evaluate(() => window.canvasPageHarness.setRole('view'))
    await page.waitForSelector(restore, { hidden: true })
    expect(await page.$('::-p-aria(Use as reference[role="button"])')).toBeNull()
    await page.locator('::-p-aria(Compare[role="button"])').click()
    await page.waitForSelector(current)
    expect(await page.$eval(current, (el) => el.getAttribute('srcdoc'))).toContain(frame.html)
    expect(await restores.jsonValue()).toEqual([])
  })
})
