import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { frameContactSheet } from '../server/frameContactSheet.ts'
import { frameScreenshot } from '../server/previews.ts'
import { frameImageBlocks } from '../server/resident/images.ts'
import { withSettleMarker } from '../server/quickScreenshot.ts'
import { findBrowserPath, openIsolatedPage } from '../server/screenshot.ts'
import { store } from '../server/store.ts'
import type { Frame } from '../shared/types.ts'

const canvasId = 'motion'
store.init([{ id: canvasId, name: 'Motion', createdAt: 0, updatedAt: 0, frames: [] }])

function frame(id: string, css: string): Frame {
  return {
    id,
    canvasId,
    name: id,
    x: 0,
    y: 0,
    width: 100,
    height: 4200,
    createdAt: 0,
    updatedAt: 1,
    updatedBy: 'test',
    html: `<!doctype html><style>
      body { margin: 0 } div { height: 100px; background: blue }
      @keyframes reveal { from { opacity: 0 } to { opacity: 1 } }
      ${css}
    </style><div></div>`,
  }
}

describe.skipIf(!findBrowserPath())('agent screenshots', () => {
  it('includes the final action below 1200px in an agent comparison', async () => {
    const poster = {
      ...frame('poster', 'div {position:fixed;bottom:0;width:100%;height:100px;background:red}'),
      width: 1080,
      height: 1350,
    }
    const { image } = await frameContactSheet([{ frame: poster, number: 2 }])
    const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true })
    const bottom = ((info.height - 30) * info.width + Math.floor(info.width / 2)) * info.channels
    expect(data[bottom]).toBeGreaterThan(220)
    expect(data[bottom + 1]).toBeLessThan(30)
  }, 30_000)

  it('returns a feed-size copy without reflowing the design for a phone viewport', async () => {
    const ad = frame('feed', '@media (min-width: 1000px) { div { height: 100vh; background: red } }')
    const blocks = await frameImageBlocks({ ...ad, width: 1080, height: 1350 }, { feedPreview: true })
    const [full, small] = blocks.flatMap((block) =>
      block.type === 'image' && block.source.type === 'base64' ? [sharp(Buffer.from(block.source.data, 'base64'))] : [],
    )
    expect(await full!.metadata()).toMatchObject({ width: 1080, height: 1350 })
    expect(await small!.metadata()).toMatchObject({ width: 360, height: 450 })
    const pixel = await small!.extract({ left: 180, top: 225, width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(240)
    expect(pixel[2]).toBeLessThan(15)
  }, 30_000)

  it('shows Orbit the footer of a tall page at the original design breakpoint', async () => {
    const tall = frame(
      'footer',
      '@media (min-width: 390px) and (min-height: 8000px) { div { position: fixed; bottom: 0; width: 100%; background: red } }',
    )
    const [image, note] = await frameImageBlocks({ ...tall, width: 390, height: 8000 }, {})
    if (image?.type !== 'image' || image.source.type !== 'base64') throw new Error('Expected screenshot')
    const shot = sharp(Buffer.from(image.source.data, 'base64'))
    expect(await shot.metadata()).toMatchObject({ width: 195, height: 4000 })
    const pixel = await shot.extract({ left: 80, top: 3980, width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(240)
    expect(pixel[1]).toBeLessThan(15)
    expect(note).toMatchObject({ type: 'text', text: expect.stringContaining('390×8000') })
  }, 30_000)

  it('finishes an entrance triggered by the final viewport, even for a cropped screenshot', async () => {
    const hero = frame('hero', '@media (min-height: 4100px) { div { animation: reveal 1s 60s both } }')
    const options = { maxHeight: 100 }
    const visible = await frameScreenshot(frame('visible', ''), 1, options)
    const hidden = await frameScreenshot(frame('hidden', 'div { opacity: 0 }'), 1, options)
    expect(visible.equals(hidden)).toBe(false)
    expect((await frameScreenshot(hero, 1, options)).equals(visible)).toBe(true)
    expect((await frameScreenshot(hero, 1, { ...options, finishAnimations: false })).equals(hidden)).toBe(true)
  }, 30_000)

  it('marks a quick screenshot ready after chained reveals, leaving loops and paused animations alone', async () => {
    const { page, close } = await openIsolatedPage()
    try {
      const html = `<!doctype html><html><head><style>
        @keyframes reveal { from { opacity: 0 } to { opacity: 1 } }
        div { animation: reveal 1s 60s both }
        span { animation: reveal 1s 60s infinite both }
        b { animation: reveal 1s 60s both paused }
      </style></head><body><div></div><span></span><b></b><i></i>
      <script>
        document.querySelector('div').onanimationend = () => {
          document.querySelector('i').animate([{opacity: 0}, {opacity: 1}], {duration: 60000, fill: 'both'})
        }
      </script></body></html>`
      await page.setContent(withSettleMarker(html, true))
      await page.waitForSelector('html[data-tondo-render-settled]', { timeout: 3000 })
      expect(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll('div,span,b,i'), (el) => el.getAnimations()[0]?.playState),
        ),
      ).toEqual(['finished', 'running', 'paused', 'finished'])
    } finally {
      await close()
    }
  }, 30_000)
})
