import { beforeEach, describe, expect, it } from 'vitest'
import type { HTTPRequest, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'

interface Rendered {
  type: string
  topLeft: number[]
  width: number
  height: number
  block: number[]
  pic: number[]
  paper: number[]
  made: number[]
  chart: number[]
  adopted: number[]
  picked: number[]
  blobbed: number[]
  chained: number[]
}

/* the user-triggered export is drawn by the browser showing the frame:
   the document, its images and fonts inlined into one SVG, painted to a
   canvas, with no server render */
describe.skipIf(!findBrowserPath())('rasterizing a frame in the browser', () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    await page.goto(fixtureUrl('frameRaster.html'))
    await page.waitForFunction(() => typeof (window as { render?: unknown }).render === 'function')
  }, 30_000)

  const render = (opts: Record<string, unknown> = {}) =>
    page.evaluate((o) => (window as unknown as { render: (o: unknown) => Promise<Rendered> }).render(o), opts)

  it('paints the frame, its image included, at the frame size', async () => {
    const out = await render()
    expect(out.type).toBe('image/png')
    expect([out.width, out.height]).toEqual([300, 300])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.pic).toEqual([0, 0, 255, 255])
    expect(out.paper).toEqual([255, 255, 255, 255])
  })

  it('turns the painted frame without reflowing the document, leaving layer clips local', async () => {
    const options = {
      width: 200,
      height: 100,
      rotation: 90,
      html: '<body style="margin:0"><div style="width:50vw;height:100vh;background:red"></div></body>',
    }
    const out = await render({ ...options, scale: 2 })
    expect([out.width, out.height]).toEqual([200, 400])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.made).toEqual([255, 255, 255, 255])
    const layer = await render({ ...options, clip: { x: 120, y: 0, width: 70, height: 60 } })
    expect([layer.width, layer.height]).toEqual([70, 60])
    expect(layer.block).toEqual([255, 255, 255, 255])
    const diagonal = await render({ ...options, rotation: -45 })
    expect([diagonal.width, diagonal.height]).toEqual([213, 213])
    expect(diagonal.topLeft[3]).toBe(0)
    expect(diagonal.made).toEqual([255, 0, 0, 255])
  })

  it('hands WebKit image exports to the server but keeps text and shapes local', async () => {
    await page.evaluate(() => Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }))
    await expect(render()).rejects.toThrow('WebKit needs the server to render images')
    await expect(
      render({ type: 'jpeg', html: '<style>body{background:url(/tests/fixtures/raster/blue.svg)}</style>' }),
    ).rejects.toThrow('WebKit needs the server to render images')
    const simple = await render({ html: '<div style="width:100px;height:100px;background:red"></div>' })
    expect(simple.block).toEqual([255, 0, 0, 255])
  })

  it('paints a translucent body background once across the 2x frame and keeps the body short', async () => {
    const html = `<!doctype html><style>
      body { position: relative; margin: 20px; background: #ff000080 }
      main { height: 60px }
      footer { position: absolute; bottom: 0; left: 0; width: 60px; height: 40px; background: blue }
    </style><main></main><footer></footer>`
    const out = await render({ html, scale: 2 })
    // The margin, body interior and area below it get the same single coat of red over white.
    expect(out.topLeft).toEqual([255, 127, 127, 255])
    expect(out.picked).toEqual(out.topLeft)
    expect(out.chained).toEqual(out.topLeft)
    // The footer still ends at y=80 in frame pixels.
    expect(out.block).toEqual([0, 0, 255, 255])
  })

  it('positions a propagated gradient from the frame edge even when the body has a margin', async () => {
    const html = `<!doctype html><style>
      body { margin: 20px; height: 60px; background: linear-gradient(to right, red 40px, blue 40px) }
    </style><body></body>`
    const out = await render({ html })
    expect(out.topLeft).toEqual([255, 0, 0, 255])
    // At x=50 the gradient has crossed the stop both inside and below the body.
    expect(out.block).toEqual([0, 0, 255, 255])
    expect(out.blobbed).toEqual([0, 0, 255, 255])
  })

  it('keeps the root background visible around and below a separately painted body', async () => {
    const html = `<!doctype html><style>
      html { background: blue }
      body { margin: 20px; height: 60px; background: red }
    </style><body></body>`
    const out = await render({ html })
    expect(out.topLeft).toEqual([0, 0, 255, 255])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.chained).toEqual([0, 0, 255, 255])
  })

  it('tiles the background at the original root height, including in a clipped export', async () => {
    const html = `<!doctype html><style>
      :root { --ink: blue }
      body { margin: 0; background: linear-gradient(red 40%, var(--ink) 40%) }
      main { height: 100px }
    </style><main></main>`
    const out = await render({ html, clip: { x: 0, y: 200, width: 100, height: 100 } })
    expect(out.topLeft).toEqual([255, 0, 0, 255])
    expect(out.block).toEqual([0, 0, 255, 255])
  })

  it('keeps negative layers in front of a repeating image loaded from frame CSS', async () => {
    const html = `<!doctype html><style>
      body { margin: 0; background: url("/tests/fixtures/raster/blue.svg") }
      main { position: relative; z-index: -2; background: red; height: 100px }
    </style><main></main>`
    const out = await render({ html })
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.chained).toEqual([0, 0, 255, 255])
  })

  it('waits for imported paint and the intrinsic height of a tiled background’s content', async () => {
    const css = encodeURIComponent('body { margin: 0; background: linear-gradient(red 40%, blue 40%) }')
    const html = `<!doctype html><style>@import url("data:text/css,${css}");</style>
      <img style="display:block;width:100px" src="/tests/fixtures/raster/blue.svg">`
    const out = await render({ html, clip: { x: 100, y: 200, width: 100, height: 100 } })
    expect(out.topLeft).toEqual([255, 0, 0, 255])
    expect(out.block).toEqual([0, 0, 255, 255])
  })

  it('keeps the translucent root coat inherited by the short body', async () => {
    const html = `<style>
      html { background: #ff000080 }
      body { margin: 0; height: 100px; background: inherit }
    </style><body></body>`
    const out = await render({ html })
    expect(out.block).toEqual([255, 63, 63, 255])
    expect(out.paper).toEqual([255, 127, 127, 255])
  })

  it('keeps a translucent image inherited from the propagated body', async () => {
    const html = `<style>
      body { margin: 0; background: linear-gradient(#ff000080, #ff000080) }
      main { height: 100px; background-image: inherit }
    </style><main></main>`
    const out = await render({ html })
    expect(out.block).toEqual([255, 63, 63, 255])
    expect(out.paper).toEqual([255, 127, 127, 255])
  })

  it('positions a content-box gradient inside the root padding', async () => {
    const html = `<style>
      html { padding-left: 20px; background: linear-gradient(to right, red 40px, blue 40px) no-repeat;
             background-origin: content-box }
      body { margin: 0; height: 100px }
    </style><body></body>`
    const out = await render({ html })
    expect(out.topLeft).toEqual([255, 255, 255, 255])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.picked).toEqual([0, 0, 255, 255])
  })

  it.each([
    ['ordinary', 'body::after { background: inherit }'],
    ['more specific', 'html body::after { background: inherit !important }'],
    ['layered', '@layer theme { #page::after { background-color: inherit !important } }'],
  ])('keeps inherited paint on generated content under %s rules', async (_, rule) => {
    const html = `<style>
      body { margin: 0; background: #ff000080 }
      body::after { content: ""; display: block; height: 100px }
      ${rule}
    </style><body id="page"></body>`
    const out = await render({ html })
    expect(out.block).toEqual([255, 63, 63, 255])
    expect(out.paper).toEqual([255, 127, 127, 255])
  })

  it.each(['body::after', 'main'])('keeps inherited paint when %s delays background changes', async (selector) => {
    const html = `<style>
      body { margin: 0; height: 300px; background: #ff000080 }
      ${selector} {
        content: ""; display: block; height: 100px;
        background: inherit !important;
        transition: background-color 1s 2s;
      }
    </style><body><main></main></body>`
    const out = await render({ html })
    expect(out.block).toEqual([255, 63, 63, 255])
    expect(out.paper).toEqual([255, 127, 127, 255])
  })

  it('keeps the root margin and each layer’s origin in a clipped 2x export', async () => {
    const html = `<style>
      html { margin: 10px; padding: 20px; border: 10px solid transparent;
        background: linear-gradient(90deg, red 40px, transparent 40px) no-repeat content-box,
                    linear-gradient(blue, blue) no-repeat padding-box,
                    linear-gradient(green, green) no-repeat border-box }
      body { margin: 0; height: 100px }
    </style><body></body>`
    const out = await render({ html, scale: 2, clip: { x: 10, y: 50, width: 200, height: 100 } })
    expect(out.topLeft).toEqual([0, 128, 0, 255])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.picked).toEqual([0, 0, 255, 255])
  })

  it('aborts a stalled font wait and removes the measurement frame', async () => {
    const result = await page.evaluate(async () => {
      const controller = new AbortController()
      const observer = new MutationObserver(() => {
        const fonts = document.querySelector('iframe')?.contentDocument?.fonts
        if (!fonts) return
        observer.disconnect()
        Object.defineProperty(fonts, 'ready', {
          get() {
            queueMicrotask(() => controller.abort(new Error('export cancelled')))
            return new Promise(() => {})
          },
        })
      })
      observer.observe(document.body, { childList: true })
      const { render } = window as unknown as { render: (o: unknown) => Promise<unknown> }
      const outcome = await Promise.race([
        render({ html: '<body>Text</body>', signal: controller.signal }).catch((error: Error) => error.message),
        new Promise((resolve) => {
          controller.signal.addEventListener('abort', () => setTimeout(() => resolve('stalled'), 0))
        }),
      ])
      return { outcome, frames: document.querySelectorAll('iframe').length }
    })
    expect(result).toEqual({ outcome: 'export cancelled', frames: 0 })
  })

  it('paints a translucent :root background only once', async () => {
    const out = await render({ html: '<style>:root { background: #ff000080 }</style>Hello' })
    expect(out.chained).toEqual([255, 127, 127, 255])
  })

  it('keeps the background probe offline and removes it after measuring', async () => {
    const requests: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/raster-probe') requests.push(request.url())
    })
    await render({
      html: `<meta http-equiv="refresh" content="0;url=/raster-probe">
      <style>body { background: red }</style><video src="/raster-probe"></video>`,
    })
    expect(requests).toEqual([])
    expect(await page.evaluate(() => document.querySelectorAll('iframe').length)).toBe(0)
  })

  it('paints short body backgrounds through the bottom of the WebKit frame', async () => {
    await page.evaluate(() => Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }))
    const out = await render({ html: '<style>body{margin:0;background:red}</style>Hello' })
    expect(out.chained).toEqual([255, 0, 0, 255])
  })

  it('also defers images in live snapshots on iOS when the saved source has none', async () => {
    await page.evaluate(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone)' }))
    await expect(render({ live: true, html: '<body></body>' })).rejects.toThrow(
      'WebKit needs the server to render images',
    )
    expect(
      await page.evaluate(() => (window as unknown as { livePreview: () => Promise<unknown> }).livePreview()),
    ).toBeNull()
  })

  it('renders at 2x for a retina export', async () => {
    const out = await render({ scale: 2 })
    expect([out.width, out.height]).toEqual([600, 600])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.pic).toEqual([0, 0, 255, 255])
  })

  it('renders at any picked scale, 3x included', async () => {
    const out = await render({ scale: 3 })
    expect([out.width, out.height]).toEqual([900, 900])
    expect(out.block).toEqual([255, 0, 0, 255])
    expect(out.pic).toEqual([0, 0, 255, 255])
  })

  it('saves an SVG that draws the frame wherever it is opened, cropped by a clip', async () => {
    const svg = (opts: Record<string, unknown>) =>
      page.evaluate(
        (o) =>
          (
            window as unknown as {
              renderSvg: (o: unknown) => Promise<{ type: string; width: number; height: number } & Rendered>
            }
          ).renderSvg(o),
        opts,
      )
    const turned = await svg({
      width: 200,
      height: 100,
      rotation: -90,
      html: '<body style="margin:0"><div style="margin-left:100px;width:100px;height:100px;background:red"></div></body>',
    })
    expect([turned.width, turned.height]).toEqual([100, 200])
    expect(turned.block).toEqual([255, 0, 0, 255])
    const whole = await svg({})
    expect(whole.type).toBe('image/svg+xml;charset=utf-8')
    expect([whole.width, whole.height]).toEqual([300, 300])
    expect(whole.block).toEqual([255, 0, 0, 255])
    expect(whole.paper).toEqual([255, 255, 255, 255])
    const piece = await svg({ clip: { x: 200, y: 0, width: 100, height: 100 } })
    expect([piece.width, piece.height]).toEqual([100, 100])
    expect(piece.topLeft).toEqual([0, 0, 255, 255])
  })

  it('lays an SVG opened as a page out at the frame size, not the window', async () => {
    const html = `<html><head>
      <style>@import url("/tests/fixtures/svgStandalone.css?direct");</style>
      <style>
        body { margin: 0 }
        .box { width: 10px; height: 10px; background: rgb(255, 0, 0) }
        @media (min-width: 600px) { .box { background: rgb(0, 128, 0) } }
        .half { width: 50vw; height: 10px }
      </style>
      <style media="(min-width: 600px)">.box { outline: 3px solid rgb(0, 0, 0) }</style>
      </head><body><div class="box"></div><div class="half"></div><div class="tall imported"></div></body></html>`
    const text = await page.evaluate(
      (h) => (window as unknown as { svgText: (o: unknown) => Promise<string> }).svgText({ html: h }),
      html,
    )
    /* a window far wider and taller than the 300px frame */
    const standalone = await pages.open()
    await standalone.setViewport({ width: 1400, height: 900 })
    await standalone.goto(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`)
    const laid = await standalone.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
      return {
        box: style('.box').backgroundColor,
        outline: style('.box').outlineStyle,
        half: style('.half').width,
        tall: style('.tall').height,
        imported: style('.imported').backgroundColor,
      }
    })
    expect(laid).toEqual({
      box: 'rgb(255, 0, 0)',
      outline: 'none',
      half: '150px',
      tall: '300px',
      imported: 'rgba(0, 0, 0, 0)',
    })
  })

  /* #508: HTML the XML serializer copies verbatim but no XML parser reads */
  const HTML_ONLY_SYNTAX = `<html lang="en"><head><style>
      * { margin: 0 }
      .block { position: absolute; left: 0; top: 0; width: 100px; height: 100px; background: rgb(255, 0, 0) }
    </style></head><body>
    <!-- Hero -- CTA -->
    <!-- ends in a dash --->
    <div class="block" data-keep="yes" xml:lang="en" @click="open = true" :class="{ on: open }" x-on:click="go()"
      v-bind:title="t" #slot="x"></div>
    <template><!-- inside -- a template --><span @click="x"></span></template>
    </body></html>`

  it('writes an SVG any XML parser reads when the frame holds HTML-only comments and attribute names', async () => {
    const text = await page.evaluate(
      (h) => (window as unknown as { svgText: (o: unknown) => Promise<string> }).svgText({ html: h }),
      HTML_ONLY_SYNTAX,
    )
    const parsed = await page.evaluate((t) => {
      const doc = new DOMParser().parseFromString(t, 'image/svg+xml')
      const block = doc.querySelector('.block')
      return {
        error: doc.querySelector('parsererror')?.textContent ?? null,
        kept: block ? Array.from(block.attributes, (a) => a.name).sort() : null,
      }
    }, text)
    expect(parsed.error).toBeNull()
    expect(parsed.kept).toEqual(['class', 'data-keep', 'xml:lang'])
  })

  it('paints such a frame in the browser rather than giving up on it', async () => {
    const out = await render({ html: HTML_ONLY_SYNTAX })
    expect(out.block).toEqual([255, 0, 0, 255])
  })

  it('keeps only the clipped box, drawn from the whole document, for an element export', async () => {
    const out = await render({ scale: 2, clip: { x: 200, y: 0, width: 100, height: 100 } })
    expect([out.width, out.height]).toEqual([200, 200])
    /* the image at the frame's right edge is now at the origin */
    expect(out.topLeft).toEqual([0, 0, 255, 255])
  })

  it('encodes a JPEG on request', async () => {
    const out = await render({ type: 'jpeg' })
    expect(out.type).toBe('image/jpeg')
    expect(out.block[0]).toBeGreaterThan(240)
    expect(out.block[1]).toBeLessThan(16)
  })

  it('paints white where the document has no background', async () => {
    const out = await render({ html: '<html><body></body></html>' })
    expect(out.paper).toEqual([255, 255, 255, 255])
  })

  it('keeps standalone PNG corners transparent and translucent ink intact, with white under JPEG', async () => {
    const html = `<body data-tondo-canvas-element="true" style="margin:0">
      <div style="width:300px;height:300px;border-radius:50%;background:#ff000080"></div>
    </body>`
    const png = await render({ html, scale: 2 })
    expect(png.topLeft).toEqual([0, 0, 0, 0])
    expect(png.paper).toEqual([255, 0, 0, 128])
    const jpeg = await render({ html, type: 'jpeg' })
    expect(jpeg.topLeft).toEqual([255, 255, 255, 255])
  })

  it('exports what the runtime shows: script-made elements, canvas pixels, adopted sheets, picked sources', async () => {
    const out = await render({ live: true, html: '<html><body></body></html>' })
    // Every child is positioned, so the live body's own height is zero.
    expect(out.block).toEqual([255, 222, 159, 255])
    expect(out.made).toEqual([0, 128, 0, 255])
    expect(out.chart).toEqual([128, 0, 128, 255])
    expect(out.adopted).toEqual([255, 128, 0, 255])
    expect(out.picked).toEqual([0, 0, 255, 255])
    expect(out.blobbed).toEqual([0, 128, 128, 255])
  })

  /* Until an image's bytes are in, the browser names no source for it. A
     snapshot taken then left a srcset image with no src (a hole in the
     picture) and an object URL as the bare blob: address, which only the
     frame's own document can read: the export failed with "Failed to fetch"
     whenever it beat the image, as on a busy runner. */
  it('reads an image the frame made from an object URL when the export beats its load', async () => {
    const out = await page.evaluate(() =>
      (window as unknown as { renderLiveAtOnce: () => Promise<Rendered> }).renderLiveAtOnce(),
    )
    expect(out.blobbed).toEqual([0, 128, 128, 255])
    expect(out.picked).toEqual([0, 0, 255, 255])
    /* an image the first one's load handler added is waited for too */
    expect(out.chained).toEqual([128, 128, 0, 255])
  })

  it('waits for an image still loading when the export is asked for', async () => {
    type Live = { showLive: () => Promise<void>; startLiveRender: () => Promise<void>; liveRender: Promise<Rendered> }
    /* the frame's own request for its srcset image is held; the export's
       later fetch of the same file, and everything else, goes through */
    let held: HTTPRequest | null = null
    let sawHeld = (): void => {}
    const requested = new Promise<void>((resolve) => (sawHeld = resolve))
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (held || !request.url().endsWith('/raster/blue.svg')) return void request.continue()
      held = request
      sawHeld()
    })
    await page.evaluate(() => (window as unknown as Live).showLive())
    await requested
    /* the runtime has the export's question while the image is still out */
    await page.evaluate(() => (window as unknown as Live).startLiveRender())
    await held!.continue()
    const out = await page.evaluate(() => (window as unknown as Live).liveRender)
    expect(out.picked).toEqual([0, 0, 255, 255])
    expect(out.blobbed).toEqual([0, 128, 128, 255])
  })

  it('rejects a frame with an image the browser cannot fetch, for the server to render', async () => {
    /* a host nothing answers on */
    const failed = await page.evaluate(() =>
      (window as unknown as { render: (o: unknown) => Promise<Rendered> })
        .render({ html: '<html><body><img src="http://127.0.0.1:9/no-cors.png"></body></html>' })
        .then(
          () => null,
          (error: Error) => error.message,
        ),
    )
    expect(failed).toMatch(/fetch/i)
  })
})
