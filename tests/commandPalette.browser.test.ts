import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const frames = ['Inbox', 'Calendar', 'Insights', 'Reports'].map((name, i) =>
  canvasFrame({ id: String(i), name, x: i * 250, y: 30 + i * 20, width: 220, height: 140 }),
)
const modal = '[data-slot="modal"][data-state="open"]'
const active = `${modal} [role="option"][aria-selected="true"]`

describe.skipIf(!findBrowserPath())('keyboard discovery on the canvas', () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    // Assert a specific platform's bindings even when the suite runs on macOS.
    await page.evaluateOnNewDocument(() =>
      Object.defineProperty(navigator, 'platform', { value: 'Linux', configurable: true }),
    )
    await page.setViewport({ width: 1366, height: 840 })
  })

  async function ctrl(key: 'a' | 'k' | 'd' | 'z' | 'Slash') {
    await page.keyboard.down('Control')
    if (key === 'Slash') await page.keyboard.down('Shift')
    await page.keyboard.press(key)
    if (key === 'Slash') await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
  }

  async function palette(query = '') {
    await ctrl('k')
    await page.waitForSelector(`${modal} input[role="combobox"]:focus`)
    await page.keyboard.type(query)
  }

  const highlighted = () => page.$eval(active, (el) => el.textContent)
  const selection = () => page.evaluate(() => window.canvasPageHarness.selectedIds())
  const close = async () => {
    await page.keyboard.press('Escape')
    await page.waitForSelector(modal, { hidden: true })
  }

  it('keeps an unavailable best match ahead of a different enabled command and respects live permission changes', async () => {
    await openCanvasPage(page, frames)
    await palette('duplicate')
    expect(await highlighted()).toContain('Select a frame or layer')
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    expect(await highlighted()).toContain('Duplicate canvas')
    await close()
    await ctrl('a')
    await palette('ctrl+d')
    expect(await highlighted()).toContain('Duplicate')
    await page.evaluate(() => window.canvasPageHarness.setRole('view'))
    await expect.poll(highlighted).toContain('Requires edit access')
    await page.keyboard.press('Enter')
    expect(await selection()).toHaveLength(4)
    await page.evaluate(() => window.canvasPageHarness.setRole('edit'))
    await expect.poll(() => page.$eval(active, (el) => el.getAttribute('aria-disabled'))).toBe('false')
    await close()
  })

  it('prioritizes the selection, runs a multi-frame edit and preserves the pick through undo and a return', async () => {
    await openCanvasPage(page, frames)
    const tops = () => page.$$eval('div[data-frame-box]', (boxes) => boxes.map((el) => el.getBoundingClientRect().top))
    await ctrl('a')
    await palette()
    expect(await page.$eval(modal, (el) => el.textContent)).toContain('4 frames selected')
    expect(await highlighted()).toContain('Zoom to selection')
    await page.keyboard.down('Alt')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.up('Alt')
    expect(await highlighted()).toContain('New canvas')
    const original = await tops()
    expect(new Set(original).size).toBe(4)
    await page.keyboard.type('top align')
    expect(await highlighted()).toContain('Align top')
    await page.keyboard.press('Enter')
    await expect.poll(async () => new Set(await tops()).size).toBe(1)
    await ctrl('z')
    await expect.poll(tops).toEqual(original)
    await palette('find')
    await page.keyboard.press('Enter')
    await page.waitForSelector('input[aria-label="Find"]:focus')
    expect(await selection()).toHaveLength(4)
  })

  it('rechecks locks after a remote edit and shows secondary bindings', async () => {
    await openCanvasPage(page, frames)
    await ctrl('a')
    await palette('distribute')
    expect(await highlighted()).toContain('Distribute horizontal spacing')
    await page.evaluate(() => {
      for (const id of ['1', '2']) window.canvasPageHarness.patchFrame(id, { locked: true })
    })
    await expect.poll(highlighted).toContain('three unlocked objects')
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} input:focus`)
    await ctrl('a')
    await page.keyboard.type('ctrl+y')
    expect(await highlighted()).toContain('Ctrl+Y')
    await close()
  })

  it('restores a field on Escape and adds an unmatched query to its draft only by explicit choice', async () => {
    await openCanvasPage(page, frames)
    await ctrl('Slash')
    await page.waitForSelector(`${modal} input:focus`)
    await close()
    await page.focus('textarea')
    await page.keyboard.type('Keep this draft')
    await palette('find')
    await page.evaluate(() => {
      for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { shiftKey: true }]) {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ...extra }))
      }
    })
    await close()
    await page.waitForSelector('textarea:focus')
    await palette('try two indigo variations')
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} input:focus`)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () =>
        document.activeElement instanceof HTMLTextAreaElement &&
        document.activeElement.value === 'Keep this draft\ntry two indigo variations',
    )
  })

  it('resolves Command and Control separately and cancels key lookup before closing the sheet', async () => {
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }))
    await openCanvasPage(page, frames)
    await ctrl('Slash')
    await page.waitForSelector(`${modal} input:focus`)
    await page.keyboard.type('cmd y')
    const results = () => page.$$eval(`${modal} li`, (items) => items.map((item) => item.textContent))
    expect(await results()).toEqual([expect.stringContaining('Outlines')])
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} input[readonly]:focus`)
    await page.keyboard.press('Escape')
    await page.waitForSelector(`${modal} input:not([readonly]):focus`)
    expect(await results()).toEqual([expect.stringContaining('Outlines')])
    await close()
  })

  it('looks up a pressed chord without firing it and supports localized and English queries on a small screen', async () => {
    await page.setViewport({ width: 360, height: 640, isMobile: true, hasTouch: true })
    await page.evaluateOnNewDocument(() => localStorage.setItem('tondo-locale', 'ru'))
    await openCanvasPage(page, frames)
    await palette('align top')
    expect(await highlighted()).toContain('По верхнему краю')
    await ctrl('Slash')
    await page.waitForSelector(`${modal} button[aria-pressed="false"]`)
    await page.keyboard.type('ctrl+k')
    const results = () => page.$$eval(`${modal} li`, (items) => items.map((item) => item.textContent))
    expect(await results()).toEqual([expect.stringContaining('Команды')])
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${modal} input[readonly]:focus`)
    await ctrl('d')
    expect(await results()).toEqual([expect.stringContaining('Дублировать')])
    expect(await selection()).toHaveLength(0)
    expect(await page.$eval(modal, (el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await ctrl('a')
    await page.keyboard.sendCharacter('линейки')
    expect(await results()).toEqual([expect.stringContaining('Линейки')])
    await close()
  })
})
