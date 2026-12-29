import { describe, expect, it } from 'vitest'
import type { ElementInfo } from '../src/lib/frameBridge'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, frameBarrier, pagePerTest } from './browser'

describe.skipIf(!findBrowserPath())('frame text paint', () => {
  const pages = pagePerTest()

  it('reports the whole stack only when the text has one known backdrop', async () => {
    const page = await pages.open()
    await page.goto(fixtureUrl('frameReplay.html'))
    await frameBarrier(page)

    async function inspect(css: string, label = 'Hello', extra = '') {
      const html = `<style>
        body { margin:0; background:white; font:16px/24px Arial }
        article { padding:16px; border-radius:12px; background:rgba(0,0,0,.5); opacity:.75 }
        p { margin:0; opacity:.8 }
        ${css}
      </style><article><p>${label}</p></article><aside>Outside${extra}</aside>`
      return page.evaluate((html) => {
        const frame = document.querySelector('iframe')!.contentWindow!
        return new Promise<ElementInfo>((resolve) => {
          function receive(event: MessageEvent) {
            if (event.source !== frame || event.data?.type !== 'tondo:inspect-result') return
            removeEventListener('message', receive)
            resolve(event.data.info)
          }
          addEventListener('message', receive)
          frame.postMessage({ type: 'tondo:html', html }, '*')
          frame.postMessage({ type: 'tondo:inspect', selector: 'p', reqId: 'paint' }, '*')
        })
      }, html)
    }

    expect((await inspect('')).textPaint).toEqual([
      { background: 'rgba(0, 0, 0, 0)', opacity: 0.8 },
      { background: 'rgba(0, 0, 0, 0.5)', opacity: 0.75 },
      { background: 'rgb(255, 255, 255)', opacity: 1 },
      { background: 'rgba(0, 0, 0, 0)', opacity: 1 },
    ])
    for (const css of [
      'article { background:linear-gradient(white, black) }',
      'article { filter:brightness(.5) }',
      'article { clip-path:circle(10px) }',
      'article { mix-blend-mode:multiply }',
      'article { mask-image:linear-gradient(black, transparent) }',
      'article { box-shadow:inset 30px 0 red }',
      'body { opacity:.5 }',
      'article { padding:0 }',
      'article { height:2px; padding:0; border-radius:0; overflow:hidden }',
      'article::before { content:""; position:absolute; inset:0; background:blue }',
      'aside { position:absolute; inset:0; pointer-events:none; background:red }',
      'p { -webkit-text-fill-color:red }',
      'p { text-shadow:0 0 3px red }',
      'p::first-letter { color:blue }',
    ]) {
      expect((await inspect(css)).textPaint, css).toBeUndefined()
    }
    expect((await inspect('', 'Hello <b>world</b>')).textPaint).toBeUndefined()
    const overlay = '<i style="position:fixed;inset:0;background:red;pointer-events:none"></i>'
    expect((await inspect('', 'Hello', overlay)).textPaint).toBeUndefined()
    expect((await inspect('', 'Hello', '<i></i>'.repeat(200))).textPaint).toBeUndefined()
  })
})
