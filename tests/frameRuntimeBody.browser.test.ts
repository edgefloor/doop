import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot.ts'
import { fixtureUrl, pagePerTest } from './browser.ts'

type Inspect = { classes: string[]; backgroundColor: string; padding: number[] } | null
type Message = { type: string; reqId?: string; info?: Inspect; html?: string }
/* the replay fixture collects every frame message on window.messages; the
   cast is inlined because puppeteer serialises each callback's source */
type Fixture = { messages: Message[]; testReady: boolean }

// Agent design systems (design.how's "glaze", "quartz") scope every rule under
// a class on <body>. The runtime morphs incoming HTML into its bootstrap
// document, so the body's own attributes have to travel too or the whole
// stylesheet matches nothing and the frame renders as browser defaults.
describe.skipIf(!findBrowserPath())('frame runtime body attributes', () => {
  const pages = pagePerTest()
  let page: Page
  let seq = 0
  beforeEach(async () => {
    seq = 0
    page = await pages.open()
    await page.goto(fixtureUrl('frameReplay.html'))
    await page.waitForFunction(
      () =>
        (window as unknown as Fixture).testReady &&
        (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:frame-ready'),
      {
        timeout: 60_000,
      },
    )
  }, 60_000)

  async function ask<T extends Message>(message: Record<string, unknown>, reply: string): Promise<T> {
    const reqId = `req-${++seq}`
    await page.evaluate((message) => document.querySelector('iframe')!.contentWindow!.postMessage(message, '*'), {
      ...message,
      reqId,
    })
    await page.waitForFunction(
      (reply, reqId) => (window as unknown as Fixture).messages.some((m) => m.type === reply && m.reqId === reqId),
      {},
      reply,
      reqId,
    )
    return page.evaluate(
      (reply, reqId) => (window as unknown as Fixture).messages.find((m) => m.type === reply && m.reqId === reqId) as T,
      reply,
      reqId,
    )
  }
  const render = (html: string) => ask({ type: 'tondo:html', html }, 'tondo:html-result')
  const inspectBody = async () =>
    (await ask<Message>({ type: 'tondo:inspect', selector: 'body' }, 'tondo:inspect-result')).info

  it('keeps loaded artwork and running scripts through sibling insertions and deletions', async () => {
    const child = page.frames().find((frame) => frame !== page.mainFrame())!
    const artwork = '<section><svg><rect width="8" height="8"/></svg><img src="/photo.jpg"></section>'
    const script = '<script>window.starts = (window.starts || 0) + 1</script>'
    await render(artwork + script)
    const image = await child.$('img')
    const vector = await child.$('rect')
    for (const prefix of ['\n<section>New</section>', '<header>Other</header>', '']) {
      await render(prefix + artwork + script)
      expect(
        await child.evaluate(
          (img, rect) => [
            img === document.querySelector('img'),
            rect === document.querySelector('rect'),
            Reflect.get(window, 'starts'),
            document.querySelector('section')?.textContent,
          ],
          image,
          vector,
        ),
      ).toEqual([true, true, 1, prefix.includes('New') ? 'New' : ''])
    }
  })

  it('settles new transitions without restarting existing motion or replacing sheets', async () => {
    const child = page.frames().find((frame) => frame !== page.mainFrame())!
    const design = (width: number) =>
      `<style>div { transition: width 30s !important }</style><div style="width:${width}px"></div><aside></aside>`
    await render(design(100))
    await child.evaluate(() => {
      const el = document.querySelector('aside')!
      el.style.transition = 'opacity 30s'
      void el.offsetWidth
      el.style.opacity = '0'
      void el.offsetWidth
      const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets')!
      Object.defineProperty(document, 'adoptedStyleSheets', {
        get: descriptor.get,
        set(value) {
          Reflect.set(window, 'replaced', true)
          descriptor.set!.call(document, value)
        },
      })
    })
    await render(design(180).replace('<aside>', '<aside style="transition: opacity 30s; opacity: 0;">'))
    expect(
      await child.evaluate(() => [
        document.querySelector('div')!.offsetWidth,
        document.querySelector('div')!.getAnimations().length,
        document.querySelector('aside')!.getAnimations().length,
        !!Reflect.get(window, 'replaced'),
      ]),
    ).toEqual([180, 0, 1, false])
  })

  const gesture = (phase: 'begin' | 'commit' | 'cancel') =>
    ask({ type: 'tondo:style-gesture', selector: 'body', phase }, 'tondo:style-gesture-result')
  const style = (styles: Record<string, string>) =>
    ask({ type: 'tondo:style', selector: 'body', styles }, 'tondo:style-result')

  async function reopen() {
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited'))
    const html = await page.evaluate(
      () => (window as unknown as Fixture).messages.find((m) => m.type === 'tondo:edited')!.html!,
    )
    await render('<body></body>')
    await render(html)
    return html
  }

  it('bounds mobile image starts and preserves queued sources across morphs and saves', async () => {
    const child = page.frames().find((f) => f !== page.mainFrame())!
    await child.evaluate(() => {
      HTMLImageElement.prototype.decode = () =>
        new Promise<void>((resolve) => {
          window.addEventListener('decoded', () => resolve(), { once: true })
        })
    })
    const images =
      '<img src="/1.png"><img src="/2.png"><picture><source srcset="/3.webp"><img src="/3.png"></picture><img src="/4.png">'
    const show = (text: string) =>
      ask({ type: 'tondo:html', html: images + text, boundedImages: true }, 'tondo:html-result')
    await show('initial')
    await show('next')
    expect(await child.evaluate(() => [...document.images].map((img) => img.getAttribute('src')))).toEqual([
      '/1.png',
      '/2.png',
      null,
      null,
    ])
    await gesture('begin')
    await style({ 'padding-top': '20px' })
    await gesture('commit')
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'tondo:edited'))
    const saved = await page.evaluate(
      () => (window as unknown as Fixture).messages.find((m) => m.type === 'tondo:edited')!.html,
    )
    expect(saved).toContain(images + 'next')
    await child.evaluate(() => window.dispatchEvent(new Event('decoded')))
    await child.waitForFunction(() => document.querySelectorAll('img[src]').length === 4)
    expect(await child.$eval('source', (el) => el.getAttribute('srcset'))).toBe('/3.webp')
  })

  it('releases removed and replaced image slots without awaiting the obsolete decodes', async () => {
    const child = page.frames().find((frame) => frame !== page.mainFrame())!
    await child.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode
      HTMLImageElement.prototype.decode = function () {
        return this.src.startsWith('data:') ? decode.call(this) : new Promise(() => {})
      }
    })
    const show = (html: string) => ask({ type: 'tondo:html', html, boundedImages: true }, 'tondo:html-result')
    await show('<img src="/a.jpg"><img src="/b.jpg">')
    const latest = await show('<img src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">')
    const reply = await ask<Message & { status: string; documentId: string }>(
      { type: 'tondo:preview-ready', documentId: latest.reqId },
      'tondo:preview-ready-result',
    )
    expect(reply).toMatchObject({ status: 'ready', documentId: latest.reqId })
  })

  it('leaves ordinary padding before a logical override when a different shorthand contains tokens', async () => {
    await render(`<body style="--space: 4px; gap: var(--space); padding: 8px; padding-inline-start: 40px">Box</body>`)
    const padding = async () => (await inspectBody())?.padding
    expect(await padding()).toEqual([8, 8, 8, 40])
    await gesture('begin')
    await style({ 'padding-top': '20px' })
    expect(await padding()).toEqual([20, 8, 8, 40])
    await gesture('cancel')
    expect(await padding()).toEqual([8, 8, 8, 40])
    await gesture('begin')
    await style({ 'padding-top': '18px' })
    await gesture('commit')
    const html = await reopen()
    expect(html).toMatch(/padding:\s*8px;\s*padding-inline-start:\s*40px/)
    expect(await padding()).toEqual([18, 8, 8, 40])
    const frame = page.frames().find((f) => f !== page.mainFrame())!
    await frame.evaluate(() => {
      document.body.style.setProperty('--space', '12px')
      document.body.dir = 'rtl'
    })
    expect(await padding()).toEqual([18, 40, 8, 8])
    expect(await frame.evaluate(() => getComputedStyle(document.body).gap)).toBe('12px')
  })

  it('keeps logical sides around repeated padding declarations through a scrub and reload', async () => {
    await render(`<style>:root { --pad: 8px; --other: 3px }</style>
      <body style="all: unset; padding: var(--other); padding-inline-start: 40px !important;
        padding: var(--pad) !important; padding-inline-end: 14px !important;
        padding-bottom: 12px !important; padding: var(--other); /* ;padding-left: 60px !important; */">Box</body>`)
    const frame = page.frames().find((f) => f !== page.mainFrame())!
    const inline = () => frame.evaluate(() => document.body.getAttribute('style'))
    const original = await inline()
    const padding = async () => (await inspectBody())?.padding
    expect(await padding()).toEqual([8, 14, 12, 8])
    await gesture('begin')
    await style({ 'padding-top': '20px' })
    expect(await padding()).toEqual([20, 14, 12, 8])
    await gesture('cancel')
    expect(await padding()).toEqual([8, 14, 12, 8])
    expect(await inline()).toBe(original)

    await gesture('begin')
    await style({ 'padding-top': '18px' })
    await style({ 'padding-top': '22px' })
    await gesture('commit')
    const html = await reopen()
    expect(html).toContain('padding-top: 22px !important')
    expect(html).not.toContain('padding-top: 18px')
    expect(await padding()).toEqual([22, 14, 12, 8])
    await frame.evaluate(() => document.documentElement.style.setProperty('--pad', '16px'))
    expect(await padding()).toEqual([22, 14, 12, 16])
  })

  it('keeps tokenized flex and gap overrides through cancellation and an unrelated edit', async () => {
    await render(`<style>:root { --size: 2 3 80px; --flow: column nowrap; --gap: 7px 9px }</style>
      <body style="display: flex; flex: var(--size) !important; flex-shrink: 4 !important;
        flex: 1; flex-flow: var(--flow); gap: var(--gap) !important; gap: 5px">Box</body>`)
    const frame = page.frames().find((f) => f !== page.mainFrame())!
    const layout = () =>
      frame.evaluate(() => {
        const cs = getComputedStyle(document.body)
        return [cs.flex, [cs.flexDirection, cs.flexWrap].join(' '), cs.gap]
      })
    const edit = { 'flex-basis': '100px', 'flex-wrap': 'wrap', 'column-gap': '15px' }
    await gesture('begin')
    await style(edit)
    expect(await layout()).toEqual(['2 4 100px', 'column wrap', '7px 15px'])
    await gesture('cancel')
    expect(await layout()).toEqual(['2 4 80px', 'column nowrap', '7px 9px'])
    await gesture('begin')
    await style(edit)
    await style({ width: '320px' })
    await gesture('commit')
    await reopen()
    expect(await layout()).toEqual(['2 4 100px', 'column wrap', '7px 15px'])
    await frame.evaluate(() => {
      document.documentElement.style.cssText = '--size: 5 6 90px; --flow: row nowrap; --gap: 11px 12px'
    })
    expect(await layout()).toEqual(['5 4 100px', 'row wrap', '11px 15px'])
  })

  it('applies styles scoped under a body class', async () => {
    await render(
      '<!doctype html><html><head><style>.glaze{background:rgb(1, 2, 3);padding:7px}</style></head>' +
        '<body class="glaze"><h1>Scoped</h1></body></html>',
    )
    const body = await inspectBody()
    expect(body?.classes).toEqual(['glaze'])
    expect(body?.backgroundColor).toBe('rgb(1, 2, 3)')
    expect(body?.padding).toEqual([7, 7, 7, 7])
  })

  it('keeps inline body styles and drops attributes the next design no longer carries', async () => {
    await render('<!doctype html><html><body style="background:rgb(4, 5, 6)"><p>Inline</p></body></html>')
    const inline = await inspectBody()
    expect(inline?.classes).toEqual([])
    expect(inline?.backgroundColor).toBe('rgb(4, 5, 6)')

    await render('<!doctype html><html><body><p>Plain</p></body></html>')
    const plain = await inspectBody()
    expect(plain?.backgroundColor).toBe('rgba(0, 0, 0, 0)')
  })

  // A frame is an artboard: content taller than it still scrolls, but no
  // scrollbar ever eats into its width, even when the design asks for one.
  it('never shows a scrollbar on the frame', async () => {
    await render(
      '<!doctype html><html><head><style>:root,body.glaze{scrollbar-width:thin!important;overflow:scroll}</style></head>' +
        '<body class="glaze" style="margin:0"><div style="height:5000px;width:5000px"></div></body></html>',
    )
    const frame = page.frames().find((f) => f !== page.mainFrame())!
    // headless Chromium hides scrollbars itself, so the gutter cannot be measured
    const widths = await frame.evaluate(() => [
      getComputedStyle(document.documentElement).scrollbarWidth,
      getComputedStyle(document.body).scrollbarWidth,
    ])
    expect(widths).toEqual(['none', 'none'])
  })
})
