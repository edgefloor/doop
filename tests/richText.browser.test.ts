import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, frameBarrier, pagePerTest } from './browser'
import type { TextFormatCommand } from '../src/lib/richText'
import type { ElementInfo, StylePatch } from '../src/lib/frameBridge'

type Fixture = {
  messages: { type: string; reqId?: string; html?: string; state?: Record<string, boolean>; info?: ElementInfo }[]
}

describe.skipIf(!findBrowserPath())('rich text editing', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  let frame: Frame

  beforeEach(async () => {
    page = await pages.open()
    await page.goto(fixtureUrl('frameReplay.html'))
    await page.waitForFunction(() =>
      (window as unknown as Fixture).messages?.some((m) => m.type === 'tondo:frame-ready'),
    )
    frame = page.frames().find((f) => f !== page.mainFrame())!
  })

  async function send(message: Record<string, unknown>) {
    await page.evaluate(
      (message) => document.querySelector('iframe')!.contentWindow!.postMessage(message, '*'),
      message,
    )
  }
  async function render(html: string) {
    await send({ type: 'tondo:html', html, reqId: 'render' })
    await frame.waitForSelector('#text')
    await send({ type: 'tondo:edit', on: true, x: 20, y: 20 })
    await frame.waitForSelector('#text[contenteditable]')
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:text-state'))
  }
  async function select(start: number, end: number) {
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await frame.evaluate(
      (start, end) => {
        // An identical selection would fire no selectionchange: clear it first.
        getSelection()!.removeAllRanges()
        const text = document.querySelector('#text')!.firstChild!
        getSelection()!.setBaseAndExtent(text, start, text, end)
      },
      start,
      end,
    )
    await frame.waitForFunction(() => getSelection()!.toString().length > 0)
    // Wait for the selectionchange message before acting from the parent.
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:text-state'))
  }
  async function format(command: TextFormatCommand) {
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await send({ type: 'tondo:text-format', command })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited'))
  }
  let nextReq = 0
  async function ask(type: 'tondo:style' | 'tondo:inspect', payload: Record<string, unknown>) {
    const reqId = `req-${++nextReq}`
    await send({ ...payload, type, reqId })
    await page.waitForFunction(
      (reqId) => (window as unknown as Fixture).messages.some((m) => m.reqId === reqId),
      {},
      reqId,
    )
    return page.evaluate((reqId) => (window as unknown as Fixture).messages.find((m) => m.reqId === reqId)!.info, reqId)
  }
  const style = (styles: StylePatch) => ask('tondo:style', { selector: '#text', styles })
  const inspect = () => ask('tondo:inspect', { selector: '#text' })
  async function savedHtml() {
    return page.evaluate(
      () => (window as unknown as Fixture).messages.filter((m) => m.type === 'tondo:edited').at(-1)!.html!,
    )
  }

  it.each([
    ['bold', 'fontWeight', '700'],
    ['italic', 'fontStyle', 'italic'],
    ['underline', 'textDecorationLine', 'underline'],
    ['strikeThrough', 'textDecorationLine', 'line-through'],
  ] as const)('formats only selected text with %s and toggles it off', async (command, property, value) => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    await format(command)
    const styles = await frame.$eval(
      '#text',
      (el, property) => ({
        selected: getComputedStyle(el.firstElementChild!)[property],
        rest: getComputedStyle(el)[property],
        text: el.textContent,
      }),
      property,
    )
    expect(styles).toEqual({ selected: value, rest: expect.not.stringContaining(value), text: 'Hello world' })
    expect(await frame.evaluate(() => getSelection()!.toString())).toBe('Hello')
    expect(await savedHtml()).not.toMatch(/contenteditable|data-v-active|data-v-boot/)
    await format(command)
    expect(
      await frame.$eval('#text', (el, property) => getComputedStyle(el.firstElementChild ?? el)[property], property),
    ).not.toContain(value)
  })

  it('scrolls to the spot a ⌘-clicked #link names, and to the top for a bare #', async () => {
    await send({
      type: 'tondo:html',
      html: '<div style="height:2000px">Top</div><h2 id="pricing">Pricing</h2><div style="height:2000px"></div>',
      reqId: 'render',
    })
    await frame.waitForSelector('#pricing')
    await send({ type: 'tondo:anchor', id: 'pricing' })
    await frame.waitForFunction(() => Math.abs(document.querySelector('#pricing')!.getBoundingClientRect().top) < 2)
    await send({ type: 'tondo:anchor', id: '' })
    await frame.waitForFunction(() => scrollY === 0)
    // an element named top wins over the top of the document, as in a browser
    await frame.evaluate(() => {
      document.querySelector('#pricing')!.id = 'top'
    })
    await send({ type: 'tondo:anchor', id: 'top' })
    await frame.waitForFunction(() => Math.abs(document.querySelector('#top')!.getBoundingClientRect().top) < 2)
  })

  it('refuses the text of a wrapper around a linked child without an empty save', async () => {
    const html = '<div id="text" data-tondo-text>Hello <span data-tondo-instance="card">Linked</span></div>'
    await send({ type: 'tondo:html', html, reqId: 'render' })
    await frame.waitForSelector('#text')
    const at = await frame.$eval('#text', (el) => {
      const rect = el.getBoundingClientRect()
      return { x: rect.left + 4, y: rect.top + 6 }
    })
    await send({ type: 'tondo:edit', on: true, protectInstances: true, ...at })
    await frameBarrier(page)
    expect(await frame.$('style[data-v-edit]')).toBeNull()
    expect(await frame.$('[contenteditable]')).toBeNull()
    await send({ type: 'tondo:edit', on: false })
    await frameBarrier(page)
    const events = await page.evaluate(() => (window as unknown as Fixture).messages.map((m) => m.type))
    expect(events).toContain('tondo:edit-esc')
    expect(events).not.toContain('tondo:edited')
  })

  it('protects linked text on entry and while moving the caret between blocks', async () => {
    const html =
      '<div data-tondo-instance="card"><div id="text" style="height:45px">Linked text</div></div><div id="free">Ordinary text</div>'
    await send({ type: 'tondo:html', html, reqId: 'render' })
    await frame.waitForSelector('#text')
    await send({ type: 'tondo:edit', on: true, protectInstances: true, x: 20, y: 20 })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edit-esc'))
    expect(await frame.$('[contenteditable]')).toBeNull()
    expect(
      await page.evaluate(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited')),
    ).toBe(false)
    await send({ type: 'tondo:edit', on: true, protectInstances: true, x: 20, y: 60 })
    await frame.waitForSelector('#free[contenteditable]')
    await frame.click('#text')
    await frame.waitForFunction(() => !document.querySelector('style[data-v-edit]'))
    expect(await frame.$('[contenteditable]')).toBeNull()
    // A compatibility client still uses the old edit protocol.
    await send({ type: 'tondo:edit', on: true, x: 20, y: 20 })
    await frame.waitForSelector('#text[contenteditable]')
  })

  it('ends an untouched edit on a click outside the text without saving prepared line breaks', async () => {
    await render('<p id="text" style="margin:0;white-space:pre-wrap">Hello\nthere</p><div style="height:300px"></div>')
    expect(await frame.$('#text br')).not.toBeNull()
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    const box = (await (await frame.frameElement())!.boundingBox())!
    await page.mouse.click(box.x + 20, box.y + 110)
    await frame.waitForFunction(() => !document.querySelector('style[data-v-edit]'))
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edit-esc'))
    expect(await frame.$('[contenteditable]')).toBeNull()
    await frameBarrier(page)
    expect(
      await page.evaluate(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited')),
    ).toBe(false)
  })

  it('keeps the edit when a text drag lets go past the text', async () => {
    await render('<p id="text" style="margin:0">Hello there</p><div style="height:300px"></div>')
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    const box = (await (await frame.frameElement())!.boundingBox())!
    await page.mouse.move(box.x + 12, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 30, box.y + 110, { steps: 5 })
    await page.mouse.up()
    // the click lands on the body, the drag's common ancestor: still editing
    // (an edit-esc would be posted before the frame answers what is asked after the click)
    await frameBarrier(page)
    expect(await frame.$('style[data-v-edit]')).not.toBeNull()
    expect(
      await page.evaluate(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edit-esc')),
    ).toBe(false)
  })

  it('types a multiword button label without activating the button or leaving the edit', async () => {
    await render('<button id="text" style="padding:20px">Buy</button>')
    await select(0, 3)
    await page.keyboard.type('Day ticket')
    expect(await frame.$eval('#text', (el) => el.textContent)).toBe('Day ticket')
    expect(await frame.evaluate(() => document.activeElement?.id)).toBe('text')
    await send({ type: 'tondo:edit', on: false })
    await expect.poll(savedHtml).toContain('Day ticket')
  })

  it("wears the canvas's cursor outside a text edit, and its own while editing", async () => {
    const cursor = (selector: string) => frame.$eval(selector, (el) => getComputedStyle(el).cursor)
    await send({
      type: 'tondo:html',
      html: '<p id="text">Read <a id="link" href="https://example.com">the docs</a></p><button id="cta" style="cursor:pointer">Go</button>',
      reqId: 'render',
    })
    await frame.waitForSelector('#link')
    // no canvas cursor, as in the prototype player: the design's own cursors stand
    expect([await cursor('#link'), await cursor('#cta')]).toEqual(['pointer', 'pointer'])

    // on the canvas a link's hand must not show through the shield
    await send({ type: 'tondo:cursor', cursor: 'default' })
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('#link')!).cursor === 'default')
    expect(await cursor('#cta')).toBe('default')

    await send({ type: 'tondo:edit', on: true, x: 20, y: 20 })
    await frame.waitForSelector('#text[contenteditable]')
    // a click on the link places the caret, so it shows the text cursor
    expect([await cursor('#link'), await cursor('#cta')]).toEqual(['text', 'pointer'])

    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('style[data-v-edit]'))
    expect([await cursor('#link'), await cursor('#cta')]).toEqual(['default', 'default'])
    await expect.poll(savedHtml).not.toContain('cursor:default')

    // the chord held over a link: the canvas asks for the hand
    await send({ type: 'tondo:cursor', cursor: 'pointer' })
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('#cta')!).cursor === 'pointer')
    // anything that could add a rule is refused, putting the design's cursors back
    await send({ type: 'tondo:cursor', cursor: 'default}body{display:none' })
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('#link')!).cursor === 'pointer')
    expect(await frame.$eval('body', (el) => getComputedStyle(el).display)).toBe('block')
  })

  it('creates separate bullets from multiline text and preserves them through reload and re-entry', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial;white-space:pre-wrap">One\nTwo</p>')
    await format('insertUnorderedList')
    expect(await frame.$$eval('#text li', (items) => items.map((li) => li.textContent))).toEqual(['One', 'Two'])
    const html = await savedHtml()
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('[contenteditable]'))
    expect(await frame.$('div#text ul')).not.toBeNull()
    await send({ type: 'tondo:html', html, reqId: 'reload' })
    await frame.waitForSelector('div#text ul')
    expect(await frame.$$eval('#text li', (items) => items.map((li) => li.textContent))).toEqual(['One', 'Two'])
    await send({ type: 'tondo:edit', on: true, x: 50, y: 20 })
    await frame.waitForSelector('#text[contenteditable]')
    await format('insertOrderedList')
    expect(await frame.$('#text ol')).not.toBeNull()
    await format('insertOrderedList')
    expect(await frame.$('#text ol')).toBeNull()
  })

  it('preserves existing list styling when applying inline formatting', async () => {
    await render(
      '<div id="text" data-tondo-text style="margin:0;font:24px Arial"><ul style="list-style:square;margin:0;padding-left:20px"><li>Hello</li></ul></div>',
    )
    await format('bold')
    expect(await frame.$eval('#text ul', (el) => getComputedStyle(el).listStyleType)).toBe('square')
    expect(await frame.$eval('#text b', (el) => el.textContent)).toBe('Hello')
  })

  it('continues a list with Enter and leaves it on an empty item', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">One</p>')
    await format('insertUnorderedList')
    await frame.evaluate(() => {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector('#text li')!)
      range.collapse(false)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await page.keyboard.press('Enter')
    await page.keyboard.type('Two')
    expect(await frame.$$eval('#text li', (items) => items.map((li) => li.textContent))).toEqual(['One', 'Two'])
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Outside')
    expect(await frame.$$eval('#text li', (items) => items.map((li) => li.textContent))).toEqual(['One', 'Two'])
    expect(await frame.$eval('#text', (el) => el.textContent)).toContain('Outside')
  })

  it.each([
    ['- ', 'ul'],
    ['* ', 'ul'],
    ['1. ', 'ol'],
  ] as const)('turns "%s" typed at the start of a line into a list', async (marker, tag) => {
    await render('<p id="text" style="margin:0;font:24px Arial">One</p>')
    await page.keyboard.press('End')
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await page.keyboard.press('Enter')
    // the new line's typing save goes out before the marker is typed
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited'))
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await page.keyboard.type(marker)
    expect(await frame.$$eval(`#text ${tag} li`, (items) => items.map((li) => li.textContent))).toEqual([''])
    // The list is saved as one discrete edit, not left to the typing debounce.
    await page.waitForFunction(
      (tag) =>
        (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited' && m.html?.includes(`<${tag}`)),
      {},
      tag,
    )
    // Past the typing debounce: the conversion was saved once, not again by the space that made it.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(
      await page.evaluate(
        () => (window as unknown as Fixture).messages.filter((m) => m.type === 'tondo:edited').length,
      ),
    ).toBe(1)
    await page.keyboard.type('Two')
    expect(await frame.$$eval(`#text ${tag} li`, (items) => items.map((li) => li.textContent))).toEqual(['Two'])
    expect(await frame.$eval('#text', (el) => el.textContent)).toBe('OneTwo')
    // Undo takes the typing, then the list, then gives the typed marker back.
    for (let i = 0; i < 3; i++) await frame.evaluate(() => document.execCommand('undo'))
    expect(await frame.$(`#text ${tag}`)).toBeNull()
    expect(await frame.$eval('#text', (el) => el.textContent?.replace(/\u00a0/g, ' '))).toBe(`One${marker}`)
  })

  it('leaves a marker typed mid-line or inside a list as text', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">One</p>')
    await page.keyboard.press('End')
    await page.keyboard.type(' - 1. * x')
    expect(await frame.$('#text ul, #text ol')).toBeNull()
    await format('insertUnorderedList')
    await caretAtEnd('#text li')
    await page.keyboard.press('Enter')
    await page.keyboard.type('1. Two')
    expect(await frame.$('#text ol')).toBeNull()
    expect(
      await frame.$$eval('#text li', (items) => items.map((li) => li.textContent?.replace(/\u00a0/g, ' '))),
    ).toEqual(['One - 1. * x', '1. Two'])
  })

  async function caretAtEnd(selector: string) {
    await frame.evaluate((selector) => {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector(selector)!)
      range.collapse(false)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    }, selector)
  }

  it('reads a marker typed across runs', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">One</p>')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('1')
    await page.keyboard.down('Control')
    await page.keyboard.press('b')
    await page.keyboard.up('Control')
    await page.keyboard.type('. Two')
    expect(await frame.$$eval('#text ol li', (items) => items.map((li) => li.textContent))).toEqual(['Two'])
  })

  it('starts a line after a <br> that ends an inline run', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial"><b>One<br></b><i>-</i></p>')
    await caretAtEnd('#text i')
    await page.keyboard.type(' Two')
    expect(await frame.$$eval('#text ul li', (items) => items.map((li) => li.textContent))).toEqual(['Two'])
  })

  it('leaves a marker after an inline-block on its line as text', async () => {
    await render(
      '<p id="text" style="margin:0;font:24px Arial">One<br><span style="display:inline-block">B</span><i>-</i></p>',
    )
    await caretAtEnd('#text i')
    await page.keyboard.type(' x')
    expect(await frame.$('#text ul')).toBeNull()
  })

  it('leaves a marker that takes in locked text alone', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">One<br><span data-tondo-locked>1</span><i>.</i></p>')
    await caretAtEnd('#text i')
    await page.keyboard.type(' x')
    expect(await frame.$('#text ol')).toBeNull()
    expect(await frame.$eval('#text [data-tondo-locked]', (el) => el.textContent)).toBe('1')
  })

  it('leaves a marker in a text root inside a list item as text', async () => {
    await render(
      '<ul style="margin:0;padding:0;list-style:none"><li><p id="text" style="margin:0;font:24px Arial">One</p></li></ul>',
    )
    expect(await frame.$eval('[contenteditable]', (el) => el.id)).toBe('text')
    await caretAtEnd('#text')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- x')
    expect(await frame.$('#text ul')).toBeNull()
  })

  it('keeps the text root when clicking formatted words, and supports native undo and redo', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    await format('bold')
    await frame.click('#text b')
    expect(await frame.$eval('[contenteditable]', (el) => el.id)).toBe('text')
    await frame.evaluate(() => document.execCommand('undo'))
    expect(await frame.$('#text b')).toBeNull()
    await frame.evaluate(() => document.execCommand('redo'))
    expect(await frame.$('#text b')).not.toBeNull()
  })

  it('supports formatting shortcuts and plain-text paste without importing clipboard markup', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    await page.keyboard.down('Control')
    await page.keyboard.press('i')
    await page.keyboard.up('Control')
    await frame.waitForSelector('#text i')
    await frame.evaluate(() => {
      const clipboard = new DataTransfer()
      clipboard.setData('text/plain', '<b>literal</b>')
      clipboard.setData('text/html', '<img src="x" onerror="alert(1)">')
      document
        .querySelector('#text')!
        .dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
    })
    expect(await frame.$eval('#text', (el) => el.textContent)).toBe('<b>literal</b> world')
    expect(await frame.$('#text img')).toBeNull()
    await send({ type: 'tondo:edit', on: false })
    await expect.poll(savedHtml).toContain('&lt;b&gt;literal&lt;/b&gt;')
  })

  it('inspects just the highlighted script and applies a variant to that range only', async () => {
    await render(`<style>@font-face{font-family:Sample;src:local("Missing");unicode-range:U+0000-024F}</style>
      <p id="text" style="margin:0;font:24px Sample,serif">Hello Буквы</p>`)
    await select(6, 11)
    expect((await inspect())?.fontExcluded).toEqual(['Cyrl'])
    await select(0, 5)
    expect((await inspect())?.fontExcluded).toBeUndefined()
    await style({ 'font-style': 'italic', 'font-weight': '700' })
    expect(
      await frame.$eval('#text', (el) => {
        const run = el.firstElementChild!
        return [
          run.textContent,
          getComputedStyle(run).fontStyle,
          getComputedStyle(run).fontWeight,
          getComputedStyle(el).fontStyle,
        ]
      }),
    ).toEqual(['Hello', 'italic', '700', 'normal'])
  })

  it('reports variant tokens on enclosing runs only where the correction would apply', async () => {
    await render(
      '<p id="text" style="margin:0;--heavy:900;--slant:italic;font:italic 900 24px Arial">Plain ' +
        '<span style="font-weight:var(--heavy)"><span style="font-style:var(--slant)"><u>Bound</u></span></span></p>',
    )
    expect((await inspect())?.fontBindings?.sort()).toEqual(['font-style', 'font-weight'])
    await select(0, 5)
    expect((await inspect())?.fontBindings).toEqual([])
    await frame.evaluate(() => {
      const node = document.querySelector('#text u')!.firstChild!
      getSelection()!.setBaseAndExtent(node, 1, node, 4)
    })
    await expect.poll(async () => (await inspect())?.fontBindings?.sort()).toEqual(['font-style', 'font-weight'])
  })

  it('edits inherited, inline and class stacks separately and restores them on cancel', async () => {
    await render(`<style>body{font-family:Old, Root, serif} .script{font-family:Old, "Arabic, Face", sans-serif!important}</style>
      <p id="text" style="margin:0">Root <span class="script"><b>العربية</b></span>
      <span style="font-family:Old, Georgia, serif">Latin</span><span style="font-family:Old, serif">End</span></p>`)
    const stacks = () => frame.$$eval('#text, #text *', (runs) => runs.map((run) => getComputedStyle(run).fontFamily))
    const initial = await stacks()
    expect(await inspect()).toMatchObject({ mixedFontStacks: true, textMixed: { fontWeight: true } })
    await ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase: 'begin' })
    const changed = await style({ 'font-family': 'system-ui, sans-serif' })
    expect(changed?.textMixed?.fontFamily).toBeUndefined()
    expect(await stacks()).toEqual([
      'system-ui, Root, serif',
      'system-ui, "Arabic, Face", sans-serif',
      'system-ui, "Arabic, Face", sans-serif',
      'system-ui, Georgia, serif',
      'system-ui, sans-serif',
    ])
    expect(await frame.$eval('#text b', (el) => el.getAttribute('style'))).toBeNull()
    await ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase: 'cancel' })
    expect(await stacks()).toEqual(initial)
    expect(await frame.$eval('.script', (el) => el.getAttribute('style'))).toBeNull()
  })

  it('keeps each selected run’s fallbacks across a partial edit and native undo', async () => {
    await render(`<style>.second{font-family:Other, "Greek, Text", serif}</style>
      <p id="text" style="margin:0;font:24px Old, Georgia, serif">First <span class="second">Δεύτερο</span> end</p>`)
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await frame.evaluate(() => {
      const el = document.querySelector('#text')!
      getSelection()!.setBaseAndExtent(el.firstChild!, 1, el.querySelector('span')!.firstChild!, 3)
    })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:text-state'))
    expect((await inspect())?.textMixed?.fontFamily).toBe(true)
    const stacks = () =>
      frame.$eval('#text', (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const result = []
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (node.textContent!.trim())
            result.push([node.textContent!.trim(), getComputedStyle(node.parentElement!).fontFamily])
        }
        return result
      })
    const initial = await stacks()
    await style({ 'font-family': 'system-ui, sans-serif' })
    expect(await frame.evaluate(() => getSelection()!.toString())).toBe('irst Δεύ')
    const edited = await stacks()
    expect(edited).toEqual([
      ['F', 'Old, Georgia, serif'],
      ['irst', 'system-ui, Georgia, serif'],
      ['Δεύ', 'system-ui, "Greek, Text", serif'],
      ['τερο', 'Other, "Greek, Text", serif'],
      ['end', 'Old, Georgia, serif'],
    ])
    await frame.evaluate(() => document.execCommand('undo'))
    expect(await stacks()).toEqual(initial)
    await frame.evaluate(() => document.execCommand('redo'))
    expect(await stacks()).toEqual(edited)
    await send({ type: 'tondo:edit', on: false })
    await expect.poll(savedHtml).toContain('system-ui, &quot;Greek, Text&quot;, serif')
    expect(await savedHtml()).not.toContain('data-tondo-run')
  })

  it('scopes Design panel text styles to the selected run and reports the layer as mixed', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    const selected = await style({ 'font-size': '32px' })
    expect(selected).toMatchObject({ fontSize: 32, textMixed: {} })
    const sizes = await frame.$eval('#text', (el) => ({
      run: getComputedStyle(el.firstElementChild!).fontSize,
      runText: el.firstElementChild!.textContent,
      rest: getComputedStyle(el).fontSize,
      fontFamily: el.firstElementChild!.getAttribute('style'),
    }))
    expect(sizes).toEqual({ run: '32px', runText: 'Hello', rest: '24px', fontFamily: 'font-size: 32px;' })
    expect(await frame.evaluate(() => getSelection()!.toString())).toBe('Hello')
    // A second edit lands on the same run rather than nesting a new one.
    await style({ color: 'rgb(255, 0, 0)' })
    expect(await frame.$$eval('#text span', (runs) => runs.map((r) => r.getAttribute('style')))).toEqual([
      'font-size: 32px; color: rgb(255, 0, 0);',
    ])
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('[contenteditable]'))
    expect(await inspect()).toMatchObject({ hasText: true, textMixed: { fontSize: true, color: true } })
    await expect.poll(savedHtml).toContain('<span style="font-size: 32px; color: rgb(255, 0, 0);">Hello</span> world')
  })

  it('makes a mixed layer uniform when a value is set on the whole element', async () => {
    await render(
      '<p id="text" style="margin:0;font:24px Arial"><span style="font-size: 32px; color: red">Hello</span> <b>world</b></p>',
    )
    expect(await inspect()).toMatchObject({ textMixed: { fontSize: true, color: true, fontWeight: true } })
    await style({ 'font-size': '20px' })
    const after = await inspect()
    expect(after).toMatchObject({ fontSize: 20, textMixed: { color: true, fontWeight: true } })
    expect(await frame.$eval('#text span', (el) => el.getAttribute('style'))).toBe('color: red;')
    await style({ color: 'rgb(0, 0, 255)' })
    expect(await frame.$eval('#text span', (el) => el.hasAttribute('style'))).toBe(false)
    expect((await inspect())?.textMixed).toEqual({ fontWeight: true })
  })

  it('treats an edited paragraph turned list as one text layer', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial;white-space:pre-wrap">One\nTwo</p>')
    await format('insertUnorderedList')
    expect(await inspect()).toMatchObject({ hasText: true, fontSize: 24 })
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('[contenteditable]'))
    expect(await inspect()).toMatchObject({ hasText: true, textMixed: {} })
  })

  it('formats whole layers from the canvas: a mixed layer becomes uniform, a uniform one toggles off', async () => {
    await send({
      type: 'tondo:html',
      html: '<p id="text" style="margin:0;font:24px Arial">Hello <b>world</b></p><p>Keep</p>',
      reqId: 'render',
    })
    await frame.waitForSelector('#text')
    const formatLayers = async (selectors: string[], command: TextFormatCommand) => {
      const reqId = `layers-${++nextReq}`
      await send({ type: 'tondo:text-format', selectors, command, reqId })
      await page.waitForFunction(
        (reqId) => (window as unknown as Fixture).messages.some((m) => m.reqId === reqId),
        {},
        reqId,
      )
      return page.evaluate(
        (reqId) =>
          (window as unknown as Fixture).messages.find((m) => m.reqId === reqId) as unknown as {
            selectors: string[] | null
          },
        reqId,
      )
    }
    expect((await formatLayers(['#text'], 'bold')).selectors).toEqual(['#text'])
    expect(await frame.$eval('#text b', (el) => el.textContent)).toBe('Hello world')
    expect(await frame.$('[contenteditable]')).toBeNull()
    expect(await inspect()).toMatchObject({ fontWeight: '700', textMixed: {} })
    await expect.poll(savedHtml).not.toMatch(/contenteditable/)
    await formatLayers(['#text'], 'bold')
    expect(await frame.$eval('#text', (el) => getComputedStyle(el).fontWeight)).toBe('400')
    expect(await frame.$('#text b')).toBeNull()
    // A paragraph turned list changes tag; the reply carries each layer's selector afterwards.
    expect((await formatLayers(['#text', 'body > p:nth-of-type(2)'], 'insertUnorderedList')).selectors).toEqual([
      '#text',
      'body:nth-of-type(1) > div:nth-of-type(2)',
    ])
    expect(await frame.$$eval('li', (items) => items.map((li) => li.textContent))).toEqual(['Hello world', 'Keep'])
    // Locked layers and edits in progress are left alone.
    await send({ type: 'tondo:html', html: '<p id="text" data-tondo-locked>Hello</p>', reqId: 'locked' })
    await frame.waitForSelector('#text[data-tondo-locked]')
    expect((await formatLayers(['#text'], 'bold')).selectors).toEqual(['#text'])
    expect(await frame.$('#text b')).toBeNull()
  })

  it("keeps a run's own font when another text property changes on it", async () => {
    await render(
      '<p id="text" style="margin:0;font:24px Arial"><span style="font-family: Georgia">Hello</span> world</p>',
    )
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await frame.evaluate(() => {
      const text = document.querySelector('#text span')!.firstChild!
      getSelection()!.setBaseAndExtent(text, 0, text, 5)
    })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:text-state'))
    await style({ 'font-size': '32px' })
    expect(await frame.$$eval('#text span', (runs) => runs.map((r) => r.getAttribute('style')))).toEqual([
      'font-family: Georgia; font-size: 32px;',
    ])
  })

  it('takes the boldness of <b> runs along when a weight is set on the whole layer', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello <b data-tondo-id="w">world</b></p>')
    expect((await inspect())?.textMixed).toEqual({ fontWeight: true })
    await style({ 'font-weight': '400' })
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe('Hello <span data-tondo-id="w">world</span>')
    expect((await inspect())?.textMixed).toEqual({})
  })

  it('keeps an edit on selected words above a rule marked !important, typed or scrubbed', async () => {
    const html =
      '<style>#text span { font-size: 16px !important }</style><p id="text" style="margin:0;font:24px Arial">Hello world</p>'
    const run = () =>
      frame.$eval('#text span', (el) => [el.getAttribute('style'), getComputedStyle(el).fontSize, el.textContent])
    await render(html)
    await select(0, 5)
    await style({ 'font-size': '32px' })
    expect(await run()).toEqual(['font-size: 32px !important;', '32px', 'Hello'])
    // Nothing of the stand-in used to match the rule stays behind.
    expect(await frame.$eval('#text', (el) => el.children.length)).toBe(1)

    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('[contenteditable]'))
    await render(html)
    await frame.waitForFunction(() => !document.querySelector('#text span'))
    await select(0, 5)
    const gesture = (phase: 'begin' | 'commit') =>
      ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase })
    await gesture('begin')
    await style({ 'font-size': '40px' })
    expect((await run())[1]).toBe('40px')
    await gesture('commit')
    expect(await run()).toEqual(['font-size: 40px !important;', '40px', 'Hello'])
    await expect.poll(savedHtml).toContain('<span style="font-size: 40px !important;">Hello</span> world')
  })

  it('copies the type of a layer formatted with ⌘B / ⌘I and pastes it over the formatting of another', async () => {
    await send({
      type: 'tondo:html',
      html:
        '<p id="source" style="margin:0;font:24px Arial;text-decoration:underline"><b><i><s>Bold</s></i></b></p>' +
        '<p id="text" style="margin:0;font:16px Arial;background:red">Plain <b>and</b> <u>marked</u></p>',
      reqId: 'render',
    })
    await frame.waitForSelector('#source')
    const reqId = `computed-${++nextReq}`
    await send({
      type: 'tondo:computed',
      selector: '#source',
      properties: ['font-weight', 'font-style', 'font-size', 'text-decoration-line'],
      fromTextRun: true,
      reqId,
    })
    await page.waitForFunction(
      (reqId) => (window as unknown as Fixture).messages.some((m) => m.reqId === reqId),
      {},
      reqId,
    )
    const copied = await page.evaluate(
      (reqId) =>
        (
          (window as unknown as Fixture).messages.find((m) => m.reqId === reqId) as unknown as {
            values: Record<string, string>
          }
        ).values,
      reqId,
    )
    // The paragraph's underline is painted on the run too, though not inherited.
    expect(copied).toEqual({
      'font-weight': '700',
      'font-style': 'italic',
      'font-size': '24px',
      'text-decoration-line': 'line-through underline',
    })

    await ask('tondo:style', {
      selector: '#text',
      styles: {
        'background-color': 'blue',
        'font-weight': '400',
        'font-style': 'italic',
        'text-decoration-line': 'none',
      },
      uniformText: true,
    })
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe('Plain <span>and</span> <span>marked</span>')
    expect(await frame.$$eval('#text span', (runs) => runs.map((r) => getComputedStyle(r).fontWeight))).toEqual([
      '400',
      '400',
    ])
    expect(await frame.$eval('#text', (el) => getComputedStyle(el).backgroundColor)).toBe('rgb(0, 0, 255)')
  })

  it('restores a cancelled size scrub on selected words and saves a committed one once', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    const gesture = (phase: 'begin' | 'commit' | 'cancel') =>
      ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase })
    await gesture('begin')
    await style({ 'font-size': '30px' })
    await style({ 'font-size': '36px' })
    expect(await frame.$eval('#text span', (el) => el.getAttribute('style'))).toBe('font-size: 36px;')
    await page.evaluate(() => {
      ;(window as unknown as Fixture).messages = []
    })
    await gesture('cancel')
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe('Hello world')
    await send({ type: 'tondo:settle', reqId: 'settled' })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.reqId === 'settled'))
    expect(
      await page.evaluate(() => (window as unknown as Fixture).messages.filter((m) => m.type === 'tondo:edited')),
    ).toEqual([])
    await select(0, 5)
    await gesture('begin')
    await style({ 'font-size': '40px' })
    await gesture('commit')
    await expect.poll(savedHtml).toContain('<span style="font-size: 40px;">Hello</span> world')
  })

  it('saves pending typing before a scrub on selected words, so a cancel leaves nothing of the preview', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await frame.evaluate(() => {
      const text = document.querySelector('#text')!.firstChild!
      getSelection()!.setBaseAndExtent(text, 11, text, 11)
    })
    await page.keyboard.type('!')
    await select(0, 5)
    await ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase: 'begin' })
    await style({ 'font-size': '36px' })
    await ask('tondo:style-gesture' as 'tondo:style', { selector: '#text', phase: 'cancel' })
    await send({ type: 'tondo:settle', reqId: 'settled' })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.reqId === 'settled'))
    await new Promise((r) => setTimeout(r, 500))
    const html = await savedHtml()
    expect(html).toContain('Hello world!')
    expect(html).not.toContain('36px')
  })

  it('keeps editing scoped to the item when a list holds a locked item', async () => {
    await send({
      type: 'tondo:html',
      html: '<ul><li id="text">Editable</li><li data-tondo-locked>Locked</li></ul>',
      reqId: 'render',
    })
    await frame.waitForSelector('#text')
    const item = await frame.$eval('#text', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await send({ type: 'tondo:edit', on: true, x: item.x, y: item.y })
    await frame.waitForSelector('[contenteditable]')
    expect(await frame.$eval('[contenteditable]', (el) => el.id)).toBe('text')
  })

  it('answers every selector afresh when a retagged layer shifts its neighbours', async () => {
    await send({
      type: 'tondo:html',
      html: '<p style="margin:0">One</p><div style="margin:0">Two</div>',
      reqId: 'render',
    })
    await frame.waitForSelector('div')
    const reqId = 'shift'
    await send({
      type: 'tondo:text-format',
      selectors: ['body > p:nth-of-type(1)', 'body > div:nth-of-type(1)'],
      command: 'insertUnorderedList',
      reqId,
    })
    await page.waitForFunction(
      (reqId) => (window as unknown as Fixture).messages.some((m) => m.reqId === reqId),
      {},
      reqId,
    )
    const reply = await page.evaluate(
      (reqId) =>
        (window as unknown as Fixture).messages.find((m) => m.reqId === reqId) as unknown as { selectors: string[] },
      reqId,
    )
    expect(reply.selectors).toEqual([
      'body:nth-of-type(1) > div:nth-of-type(1)',
      'body:nth-of-type(1) > div:nth-of-type(2)',
    ])
    expect(await frame.$$eval('div', (divs) => divs.map((d) => d.textContent))).toEqual(['One', 'Two'])
  })

  it('puts a Design panel edit on selected words into the native undo history', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await select(0, 5)
    await style({ color: 'rgb(255, 0, 0)' })
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe(
      '<span style="color: rgb(255, 0, 0);">Hello</span> world',
    )
    await frame.evaluate(() => document.execCommand('undo'))
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe('Hello world')
    await frame.evaluate(() => document.execCommand('redo'))
    expect(await frame.$eval('#text', (el) => el.innerHTML)).toBe(
      '<span style="color: rgb(255, 0, 0);">Hello</span> world',
    )
  })

  it('keeps what a paragraph owed to its rules when a list turns it into a div', async () => {
    await send({
      type: 'tondo:html',
      html:
        '<style>p.card{padding:10px;background:rgb(0, 128, 0);border:2px solid rgb(0, 0, 255)}</style>' +
        '<p id="text" class="card" style="font:24px Arial">One</p>',
      reqId: 'render',
    })
    await frame.waitForSelector('#text')
    const at = await frame.$eval('#text', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await send({ type: 'tondo:edit', on: true, x: at.x, y: at.y })
    await frame.waitForSelector('#text[contenteditable]')
    await format('insertUnorderedList')
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForSelector('div#text')
    const styles = await frame.$eval('div#text', (el) => {
      const cs = getComputedStyle(el)
      return [cs.paddingLeft, cs.backgroundColor, cs.borderTopWidth, cs.marginTop, cs.fontSize]
    })
    expect(styles).toEqual(['10px', 'rgb(0, 128, 0)', '2px', '24px', '24px'])
    const inline = (await savedHtml()).match(/<div id="text"[^>]*style="([^"]*)"/)?.[1]
    expect(inline).not.toMatch(/(^|;\s*)(width|height|transform-origin):/)
  })

  it('formats an existing list layer whole and shows its text in the panel', async () => {
    await send({ type: 'tondo:html', html: '<ul id="text"><li>One</li><li>Two</li></ul>', reqId: 'render' })
    await frame.waitForSelector('#text')
    expect(await inspect()).toMatchObject({ hasText: true, textMixed: {} })
    const reqId = 'list-layer'
    await send({ type: 'tondo:text-format', selectors: ['#text'], command: 'bold', reqId })
    await page.waitForFunction(
      (reqId) => (window as unknown as Fixture).messages.some((m) => m.reqId === reqId),
      {},
      reqId,
    )
    expect(await frame.$$eval('#text li b', (runs) => runs.map((r) => r.textContent))).toEqual(['One', 'Two'])
  })

  it('ignores commands after editing ends and on locked text', async () => {
    await render('<p id="text" style="margin:0;font:24px Arial">Hello world</p>')
    await send({ type: 'tondo:edit', on: false })
    await frame.waitForFunction(() => !document.querySelector('[contenteditable]'))
    await send({ type: 'tondo:text-format', command: 'bold' })
    await send({ type: 'tondo:html', html: '<p id="text" data-tondo-locked>Hello world</p>' })
    await frame.waitForSelector('#text[data-tondo-locked]')
    await send({ type: 'tondo:edit', on: true, x: 20, y: 20 })
    await send({ type: 'tondo:text-format', command: 'bold' })
    await send({ type: 'tondo:settle', reqId: 'settled' })
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.reqId === 'settled'))
    expect(await frame.$('[contenteditable]')).toBeNull()
    expect(await frame.$('#text b')).toBeNull()
  })
})
