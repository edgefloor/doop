import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const board = canvasFrame({ id: 'board', name: 'Board', x: 0, y: 0, width: 294, height: 256 })
const LAYERS = '[data-slot="panel"]:has([aria-label="Resize Layers panel"])'
const AGENTS = '[data-slot="panel"]:has([aria-label="Resize Agents panel"])'
const FIND = '[data-slot="find"] input'
const INSPECT_ELEMENT = '[role="toolbar"] button[aria-label="Element properties"]'
const LAYERS_BUTTON = '[role="toolbar"][aria-label="Layers panel"] button[aria-label^="Layers"]'

/* The layout is the window's width and its pointer together (readCanvasLayout), and part of what follows it is CSS. */
describe.skipIf(!findBrowserPath())('the canvas layout by width and pointer', () => {
  const pages = pagePerTest()

  function resize(page: Page, width: number, pointer: 'mouse' | 'touch') {
    const touch = pointer === 'touch'
    return page.setViewport({ width, height: 916, isMobile: touch, hasTouch: touch })
  }

  it('keeps file controls with the title and leaves room for presence at the first wide layout', async () => {
    const page = await pages.open()
    await resize(page, 950, 'mouse')
    await openCanvasPage(page, [board], '', { name: 'A very long document title '.repeat(6) })
    const bounds = await page.$eval('[data-slot="top-bar"]', (bar) => {
      const pills = Array.from(bar.querySelectorAll('[data-slot="bar-pill"]'))
      const documentPill = bar.querySelector('[data-title-input]')!.closest('[data-slot="bar-pill"]')!
      const presence = bar.querySelector('[aria-live="polite"]')!
      return {
        files: documentPill.textContent,
        room: pills.every(
          (el, i) => !i || el.getBoundingClientRect().left > pills[i - 1]!.getBoundingClientRect().right,
        ),
        statusFits: presence.scrollWidth <= presence.clientWidth,
        controlsFit: bar.scrollWidth <= bar.clientWidth,
      }
    })
    expect(bounds.files).toContain('Import')
    expect(bounds.files).toContain('Export')
    expect(bounds.files).not.toContain('Share')
    expect(bounds).toMatchObject({ room: true, statusFits: true, controlsFit: true })
  })

  it('keeps the board open at laptop widths until Agents is requested', async () => {
    const page = await pages.open()
    await resize(page, 950, 'mouse')
    await openCanvasPage(page, [board])
    await page.waitForSelector(LAYERS)
    expect(await page.$(AGENTS)).toBeNull()
    await page.click('[data-slot="top-bar"] button::-p-text(Ask Orbit)')
    await page.waitForSelector(AGENTS)
    await page.locator(AGENTS + ' button::-p-text(Edit Board)').click()
    await page.waitForSelector(AGENTS + ' [data-slot="chip"]')
    const visible = await page.$eval(AGENTS, (panel) => {
      const row = panel.querySelector('[data-slot="chip"]')!.parentElement!
      return row.scrollWidth <= row.clientWidth
    })
    expect(visible).toBe(true)
    const frame = await page.$eval('iframe', (el) => el.getBoundingClientRect().right)
    expect(frame).toBeLessThan(await page.$eval(AGENTS, (el) => el.getBoundingClientRect().left))
    await page.click('button[aria-label="Zoom in"]')
    const camera = () => page.$eval('.world', (el) => (el as HTMLElement).style.transform)
    const chosen = await camera()
    await page.click('[aria-label="Page settings"]')
    await page.waitForSelector(AGENTS, { hidden: true })
    await page.waitForSelector('[data-slot="panel"] input[aria-label="Background"]')
    expect(await page.$(LAYERS)).not.toBeNull()
    expect(await camera()).toBe(chosen)
  })

  it('opens a shared frame on a phone with the design visible until its title is tapped', async () => {
    const page = await pages.open()
    await resize(page, 390, 'touch')
    await openCanvasPage(page, [board], '?frame=board')
    await page.waitForFunction(() => window.canvasPageHarness.selectedIds()[0] === 'board')
    await page.waitForSelector('iframe[title="Board"]', { visible: true })
    expect(await page.$('[role="dialog"]')).toBeNull()
    await page.tap('[data-frame-title]')
    await page.waitForSelector('[role="dialog"] ::-p-text(Frame inspector)')
  })

  it('shows the original welcome frame as Tondo above the phone tools', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 400, height: 710, isMobile: true, hasTouch: true })
    const demo = {
      ...canvasFrame({ id: 'welcome', name: 'Welcome to Doop', x: 120, y: 120, width: 760, height: 560 }),
      demo: true,
      updatedBy: 'Doop',
      html: '<body><span class="sig">— Doop</span></body>',
    }
    await openCanvasPage(page, [demo])
    await page.waitForSelector('::-p-text(Welcome to Tondo)')
    const box = await page.evaluate(() => {
      const frame = document.querySelector('iframe')!.getBoundingClientRect()
      const tools = document.querySelector('[aria-label="Canvas tools"]')!.getBoundingClientRect()
      const zoom = document.querySelector('button[aria-label="Zoom level"]')!.getBoundingClientRect()
      return {
        above: frame.bottom < tools.top && frame.top > zoom.bottom,
        width: frame.width,
        text: document.body.innerText,
      }
    })
    expect(box.above).toBe(true)
    expect(box.width).toBeCloseTo(352, 0)
    expect(box.text).not.toContain('Welcome to Doop')
  })

  it.each([320, 360, 390, 844])(
    'keeps phone zoom, onboarding and panel shortcuts on one row at %ipx',
    async (width) => {
      const page = await pages.open()
      await page.setViewport({ width, height: width > 600 ? 390 : 640, isMobile: true, hasTouch: true })
      await openCanvasPage(page, [board])
      const level = 'button[aria-label="Zoom level"]'
      const controls = await page.evaluate(() => {
        const row = document.querySelector('button[aria-label="Zoom level"]')!.closest('[data-canvas-tools]')!
        return [...row.children].map((el) => {
          const { x, right, y, height } = el.getBoundingClientRect()
          return { x, right, y, height }
        })
      })
      expect(controls).toHaveLength(3)
      for (const [i, control] of controls.entries()) {
        expect(control.x).toBeGreaterThan(controls[i - 1]?.right ?? 0)
        expect(control.right).toBeLessThan(width)
        expect(control.y).toBe(controls[0]!.y)
        expect(control.height).toBeGreaterThanOrEqual(40)
      }
      await page.tap(level)
      await page.waitForSelector('input[aria-label="Zoom level"]')
      expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT')

      await page.keyboard.press('Escape')
      await page.tap('button[aria-label^="Agents"]')
      await page.waitForSelector('textarea[aria-label="Ask Orbit"]', { visible: true })
      const composer = await page.evaluate(() => {
        const input = document.querySelector('textarea[aria-label="Ask Orbit"]')!
        const panel = input.closest('[role=dialog]')!
        return {
          focused: input === document.activeElement,
          scrollWidth: panel.scrollWidth,
          font: getComputedStyle(input).fontSize,
        }
      })
      expect(composer.focused).toBe(false)
      expect(composer.font).toBe('16px')
      expect(composer.scrollWidth).toBeLessThanOrEqual(width)
    },
  )

  it.each([
    { width: 639, pointer: 'mouse', rail: 'bottom' },
    { width: 640, pointer: 'mouse', rail: 'side' },
    { width: 900, pointer: 'mouse', rail: 'side' },
    { width: 901, pointer: 'mouse', rail: 'side' },
    { width: 640, pointer: 'touch', rail: 'bottom' },
    { width: 900, pointer: 'touch', rail: 'bottom' },
    { width: 901, pointer: 'touch', rail: 'side' },
  ] as const)('puts the tool rail at the $rail at $width px with a $pointer', async ({ width, pointer, rail }) => {
    const page = await pages.open()
    await resize(page, width, pointer)
    await openCanvasPage(page, [board])
    const seen = await page.evaluate(() => {
      const tools = document.querySelector('[role="toolbar"][aria-label="Canvas tools"]')!
      const box = tools.getBoundingClientRect()
      const bar = document.querySelector('[data-slot="top-bar"]')!.getBoundingClientRect()
      return {
        orientation: tools.getAttribute('aria-orientation'),
        drawn: box.width > box.height ? 'horizontal' : 'vertical',
        clearOfTheBar: box.top >= bar.bottom,
        alongTheBottom: box.top > innerHeight / 2,
      }
    })
    const orientation = rail === 'bottom' ? 'horizontal' : 'vertical'
    expect(seen).toEqual({
      orientation,
      drawn: orientation,
      clearOfTheBar: true,
      alongTheBottom: rail === 'bottom',
    })
  })

  it('folds onboarding clear of desktop zoom and lets a keyboard user reopen it', async () => {
    const page = await pages.open()
    await resize(page, 680, 'mouse')
    await openCanvasPage(page, [board])
    await page.click(LAYERS_BUTTON)
    await page.waitForSelector(LAYERS)
    const toggle = 'aside[aria-label="Getting started"] button[aria-expanded]'
    await page.waitForSelector(toggle + '[aria-expanded="false"]')
    await page.focus(toggle)
    await page.keyboard.press('Enter')
    await page.waitForSelector(toggle + '[aria-expanded="true"]')
    const gap = await page.evaluate(() => {
      const zoom = document.querySelector('button[aria-label="Zoom to fit"]')!.getBoundingClientRect()
      const card = document.querySelector('aside[aria-label="Getting started"]')!.getBoundingClientRect()
      return zoom.top - card.bottom
    })
    expect(gap).toBeGreaterThan(0)
    await page.keyboard.press('Enter')
    await page.waitForSelector(toggle + '[aria-expanded="false"]')
  })

  it('starts a narrow window with Layers closed and leaves the choice made in a wide one alone', async () => {
    const page = await pages.open()
    await resize(page, 760, 'mouse')
    await openCanvasPage(page, [board])
    const saved = () => page.evaluate(() => localStorage.getItem('tondo:layers-open'))
    expect(await page.$(LAYERS)).toBeNull()

    await page.click(LAYERS_BUTTON)
    await page.waitForSelector(LAYERS)
    await page.click(`${LAYERS} button[aria-label="Collapse panel"]`)
    await page.waitForSelector(LAYERS, { hidden: true })
    expect(await saved()).toBeNull()

    await resize(page, 1440, 'mouse')
    await page.waitForSelector(LAYERS)
    await resize(page, 760, 'mouse')
    await page.waitForSelector(LAYERS, { hidden: true })
  })

  it.each([
    { width: 760, pointer: 'mouse', size: '12.5px' },
    { width: 1440, pointer: 'mouse', size: '12.5px' },
    /* under 16px, iOS zooms into a focused field */
    { width: 760, pointer: 'touch', size: '16px' },
  ] as const)('draws the Find field at $size at $width px with a $pointer', async ({ width, pointer, size }) => {
    const page = await pages.open()
    await resize(page, width, pointer)
    await openCanvasPage(page, [board])
    await page.keyboard.down('Meta')
    await page.keyboard.press('f')
    await page.keyboard.up('Meta')
    await page.waitForSelector(FIND)
    expect(await page.$eval(FIND, (el) => getComputedStyle(el).fontSize)).toBe(size)
  })

  it('keeps Layers open while its rows are picked in a narrow window, until the properties are asked for', async () => {
    const page = await pages.open()
    await resize(page, 760, 'mouse')
    const html = '<body><p id="one">One</p><p id="two">Two</p></body>'
    await openCanvasPage(page, [{ ...board, html }])
    await page.click(LAYERS_BUTTON)
    await page.waitForSelector('[role="treeitem"][data-row-key="board"]')
    await page.click('[role="treeitem"][data-row-key="board"]')
    await page.waitForSelector('[role="treeitem"][data-row-key="board|#one"]')
    for (const id of ['one', 'two']) {
      await page.keyboard.press('ArrowDown')
      await page.waitForSelector(`[role="treeitem"][data-row-key="board|#${id}"][aria-selected="true"]`)
    }

    await page.click(INSPECT_ELEMENT)
    await page.waitForSelector(LAYERS, { hidden: true })
    expect(await page.$(INSPECT_ELEMENT)).toBeNull()
  })

  it('opens with Agents in a wide window only, and keeps it when that window is narrowed', async () => {
    const page = await pages.open()
    await resize(page, 760, 'mouse')
    await openCanvasPage(page, [board])
    expect(await page.$(AGENTS)).toBeNull()

    await resize(page, 1440, 'mouse')
    await page.reload()
    await page.waitForFunction(() => 'canvasPageHarness' in window)
    await page.waitForSelector(AGENTS)
    await resize(page, 760, 'mouse')
    await page.waitForSelector(LAYERS, { hidden: true })
    expect(await page.$(AGENTS)).not.toBeNull()
  })

  it('keeps a manually positioned frame in view as the window narrows', async () => {
    const page = await pages.open()
    await resize(page, 1440, 'mouse')
    await openCanvasPage(page, [board])
    await page.evaluate(() => window.canvasPageHarness.pan(31))
    const offset = () => {
      const box = document.querySelector('iframe[data-tondo-frame]')!.getBoundingClientRect()
      return { x: box.left + box.width / 2 - innerWidth / 2, width: box.width }
    }
    const before = await page.evaluate(offset)
    for (const width of [1150, 390, 1440]) {
      await resize(page, width, 'mouse')
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const after = await page.evaluate(offset)
      expect(after.x).toBeCloseTo(before.x, 0)
      expect(after.width).toBeCloseTo(before.width, 0)
    }
  })

  it('draws the phone strip as the desktop rail on its side', async () => {
    const page = await pages.open()
    /* the rail's thickness, and where each part starts and ends along it */
    const measure = async (width: number) => {
      await resize(page, width, 'touch')
      await page.waitForSelector(
        `[aria-label="Canvas tools"][aria-orientation="${width < 901 ? 'horizontal' : 'vertical'}"]`,
      )
      return page.evaluate(() => {
        const tools = document.querySelector('[role="toolbar"][aria-label="Canvas tools"]')!
        const bar = tools.getBoundingClientRect()
        const across = bar.width > bar.height
        const parts = [...tools.querySelectorAll('[data-slot="toolbar-button"], [data-slot="toolbar-divider"]')]
        return {
          thickness: across ? bar.height : bar.width,
          length: across ? bar.width : bar.height,
          parts: parts.map((part) => {
            const box = part.getBoundingClientRect()
            return across
              ? { start: box.left - bar.left, length: box.width, inset: box.top - bar.top, thickness: box.height }
              : { start: box.top - bar.top, length: box.height, inset: box.left - bar.left, thickness: box.width }
          }),
        }
      })
    }
    await resize(page, 901, 'touch')
    await openCanvasPage(page, [board])
    const rail = await measure(901)
    expect(rail.parts).toHaveLength(12)
    expect(await measure(900)).toEqual(rail)
  })

  it('leaves a finger more room than the button it sees', async () => {
    const page = await pages.open()
    await resize(page, 390, 'touch')
    await openCanvasPage(page, [board])
    const hand = await page.$eval('[aria-label="Canvas tools"] [aria-label="Hand"]', (button) => {
      const { left, right, top, bottom } = button.getBoundingClientRect()
      return { middle: (left + right) / 2, right, top, bottom }
    })
    const toolAfterTap = async (x: number, y: number) => {
      await page.click('[aria-label="Canvas tools"] [aria-label="Select"]')
      await page.mouse.click(x, y)
      return page.evaluate(() => window.canvasPageHarness.tool())
    }
    expect(await toolAfterTap(hand.middle, hand.top - 3)).toBe('hand')
    expect(await toolAfterTap(hand.middle, hand.bottom + 3)).toBe('hand')
    /* the 2px between two buttons belong to one or the other */
    expect(['hand', 'frame']).toContain(await toolAfterTap(hand.right + 1, hand.top + 1))
  })

  /* one list (CanvasActions) drawn three ways */
  const ACTIONS = '[data-slot="top-bar"] button[aria-label="Canvas actions"]'
  it.each([768, 844])('keeps touch tools and the last menu action reachable in a short %ipx window', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 320, isMobile: true, hasTouch: true })
    await openCanvasPage(page, [{ ...board, width: 700, height: 510 }])
    await page.waitForSelector('iframe')
    const visible = await page.evaluate(() => {
      const frame = document.querySelector('iframe')!.getBoundingClientRect()
      const rail = document.querySelector('[aria-label="Canvas tools"]')!.getBoundingClientRect()
      const bar = document.querySelector('[data-slot="top-bar"]')!.getBoundingClientRect()
      return frame.top > bar.bottom && frame.bottom < rail.top
    })
    expect(visible).toBe(true)
    const spacing = await page.evaluate(() => {
      const rail = document.querySelector('[aria-label="Canvas tools"]')!.getBoundingClientRect()
      const wings = document.querySelector('button[aria-label="Zoom level"]')!.closest('[data-canvas-tools]')!
      return [...wings.children].map((child) => {
        const bounds = child.getBoundingClientRect()
        return bounds.top > innerHeight / 2 && (bounds.right < rail.left || bounds.left > rail.right)
      })
    })
    expect(spacing).toEqual([true, true, true])
    await page.tap(ACTIONS)
    await page.waitForSelector('[role=dialog] button::-p-text(Settings)')
    const fits = await page.$eval('[role=dialog]', async (dialog) => {
      await Promise.all(dialog.getAnimations().map((animation) => animation.finished))
      const sheet = dialog.getBoundingClientRect()
      return (
        sheet.top >= 0 &&
        sheet.bottom <= innerHeight + 1 &&
        [...dialog.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect()
          return rect.top >= sheet.top && rect.bottom <= sheet.bottom + 1
        })
      )
    })
    expect(fits).toBe(true)
  })

  const sheet = '[data-slot="sheet-content"][data-state="open"]'

  async function tabIntoSheet(page: Page) {
    // The sheet takes focus without summoning the software keyboard. On
    // the body, Tab would walk the frame selection behind the sheet.
    await page.waitForSelector(sheet + ':focus')
    await page.keyboard.press('Tab')
    await page.waitForSelector(sheet + ' :focus')
  }

  it('keeps the first phone tap and Escape with Export when Agents becomes a sheet', async () => {
    const page = await pages.open()
    await resize(page, 1440, 'touch')
    await openCanvasPage(page, [board, { ...board, id: 'flyer', name: 'Flyer', x: 360 }])
    await page.waitForSelector(AGENTS)
    await page.click('[data-slot="top-bar"] button::-p-text(Export)')
    await page.locator('[data-slot="modal"] ::-p-text(PDF document)').click()
    const move = '[aria-label="Move Board, Page 1"]'
    await page.waitForSelector(move)
    await page.focus(move)

    await resize(page, 390, 'touch')
    await page.waitForSelector('[aria-label="Canvas tools"][aria-orientation="horizontal"]')
    await page.tap(move)
    await page.waitForSelector('[role="menuitemradio"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector(move + ':focus')
    await page.keyboard.press('Escape')
    await page.waitForSelector(sheet + ' textarea[aria-label="Ask Orbit"]')
    expect(await page.$('[data-slot="modal"][data-state="open"]')).toBeNull()
    await tabIntoSheet(page)
  })

  it('keeps a focused draft through repeated layout changes with both desktop panels open', async () => {
    const page = await pages.open()
    await resize(page, 1440, 'touch')
    await openCanvasPage(page, [board, { ...board, id: 'flyer', name: 'Flyer', x: 360 }], '?frame=board')
    await page.locator('button[title^="You are"]').click()
    await page.waitForSelector('#display-name')
    await page.focus('#display-name')
    await page.keyboard.press('End')
    await page.keyboard.type(' Studio')
    const draft = () => page.$eval('#display-name', (input) => (input as HTMLInputElement).value)
    const name = await draft()
    await resize(page, 375, 'touch')
    await page.waitForSelector('[aria-label="Canvas tools"][aria-orientation="horizontal"]')
    await page.tap('#display-name')
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    expect(await draft()).toBe(name + '!')

    await resize(page, 1440, 'touch')
    await page.waitForSelector(AGENTS)
    expect(await page.$('#display-name:focus')).not.toBeNull()
    expect(await draft()).toBe(name + '!')
    await resize(page, 900, 'touch')
    await page.waitForSelector('[aria-label="Canvas tools"][aria-orientation="horizontal"]')
    await page.touchscreen.tap(10, 10)
    await page.waitForSelector('[data-slot="modal"]', { hidden: true })
    await page.waitForSelector(sheet + ' textarea[aria-label="Ask Orbit"]')
    expect(await page.$$(sheet)).toHaveLength(1)
    await tabIntoSheet(page)
    expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['board'])
    await page.keyboard.press('Escape')
    await page.waitForSelector(sheet + ' ::-p-text(Frame inspector)')
    await tabIntoSheet(page)
    expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['board'])
  })

  const layouts = [
    { width: 1440, pointer: 'mouse', items: '[data-slot="top-bar"] button' },
    { width: 760, pointer: 'mouse', items: '[role="menuitem"]' },
    { width: 390, pointer: 'touch', items: '[role="dialog"] button' },
  ] as const
  const shownActions = (page: Page, items: string) =>
    page.$$eval(items, (els) =>
      els
        .map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '')
        .map((name) => name.replace(/^Present .*/, 'Present'))
        .filter((name) => /^(Import|Export|Share|Present)$/.test(name)),
    )

  it.each(layouts)('offers the same canvas actions at $width px with a $pointer', async ({ width, pointer, items }) => {
    const page = await pages.open()
    await resize(page, width, pointer)
    await openCanvasPage(page, [board])
    if (width < 901) await page.click(ACTIONS)
    await page.waitForSelector(items)
    expect(await shownActions(page, items)).toEqual(['Import', 'Export', 'Share', 'Present'])

    const [exportAction] = await page.$$(`${items}::-p-text(Export)`)
    await exportAction!.click()
    await page.waitForSelector('[role="dialog"] ::-p-text(Export from Tondo)')
  })

  it.each(layouts)(
    'keeps the canvas selection intact inside Export at $width px',
    async ({ width, pointer, items }) => {
      const page = await pages.open()
      await resize(page, width, pointer)
      const second = { ...board, id: 'flyer', name: 'Flyer', x: 360 }
      await openCanvasPage(page, [board, second], '?frame=board')
      if (pointer === 'touch') expect(await page.$('[data-slot="sheet-content"]')).toBeNull()
      const modal = '[data-slot="modal"][data-state="open"]'
      expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['board'])
      if (width < 901) await page.click(ACTIONS)
      const action = await page.waitForSelector(`${items}::-p-text(Export)`)
      await action!.click()
      await page.waitForSelector(modal)
      await page.focus(modal + ' button[aria-label="Close"]')
      await page.keyboard.press('KeyR')
      await page.keyboard.press('Delete')
      const handled = await page.evaluate(() => {
        const cut = new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })
        document.activeElement!.dispatchEvent(cut)
        return cut.defaultPrevented
      })
      expect(handled).toBe(false)
      expect(await page.evaluate(() => window.canvasPageHarness.tool())).toBe('select')
      await page.keyboard.press('Escape')
      await page.waitForSelector(modal, { hidden: true })
      // The other frame can be outside the phone viewport and unmounted.
      expect(await page.evaluate(() => window.canvasPageHarness.frameIds())).toEqual(['board', 'flyer'])
      expect(await page.evaluate(() => window.canvasPageHarness.selectedIds())).toEqual(['board'])
      await page.keyboard.press('KeyR')
      await page.waitForFunction(() => window.canvasPageHarness.tool() === 'rectangle')
    },
  )

  it.each(layouts)('leaves Import out for a viewer at $width px with a $pointer', async ({ width, pointer, items }) => {
    const page = await pages.open()
    await resize(page, width, pointer)
    await openCanvasPage(page, [board], '', { role: 'view' })
    if (width < 901) await page.click(ACTIONS)
    await page.waitForSelector(items)
    expect(await shownActions(page, items)).toEqual(['Export', 'Share', 'Present'])
  })
})
