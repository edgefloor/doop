import type { Page } from 'puppeteer-core'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import type { DesignToken } from '../shared/designTokens'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame } from './canvasPageFixture'

const leading = 'input[aria-label="Line height"]'
const tracking = 'input[aria-label="Letter spacing"]'

async function enter(page: Page, selector: string, value: string) {
  await page.$eval(selector, (el) => (el as HTMLInputElement).select())
  await page.keyboard.press('Backspace')
  if (value) await page.keyboard.sendCharacter(value)
  await page.keyboard.press('Enter')
}

async function drag(page: Page, selector: string, dx: number) {
  const grip = (await page.waitForSelector(`label:has(${selector}) [data-scrub]`))!
  await grip.scrollIntoView()
  const box = (await grip.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 3 })
}

describe.skipIf(!findBrowserPath())('text rhythm in the Design panel', () => {
  const pages = pagePerTest()

  async function open(html: string, multiple = false) {
    const page = await pages.open()
    const saved: string[] = []
    const board = canvasFrame({ id: 'f', name: 'Draft', x: 0, y: 0, width: 420, height: 360 })
    board.html = html
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (request.method() !== 'PATCH' || new URL(request.url()).pathname !== '/api/frames/f') return request.continue()
      const patch = JSON.parse(request.postData()!)
      if (patch.html) saved.push(patch.html)
      await request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...board, ...patch }),
      })
    })
    await page.goto(fixtureUrl('elementPanel.html'))
    await page.evaluate((board) => window.elementPanelHarness.seed(board), board)
    const frame = (await (await page.waitForSelector('iframe'))!.contentFrame())!
    await frame.waitForSelector('#a')
    await page.evaluate((multiple) => {
      window.elementPanelHarness.select('#a')
      if (multiple) window.elementPanelHarness.pickAlso('#b')
    }, multiple)
    await page.waitForSelector(leading)
    const values = () => page.$$eval(`${leading},${tracking}`, (els) => els.map((el) => (el as HTMLInputElement).value))
    return { page, frame, saved, values }
  }

  it('keeps CSS units and fractional precision, rejects invalid lengths and clears to the stylesheet', async () => {
    const { page, frame, values, saved } = await open(`<style>body{font:18px/1.45 Georgia}</style>
      <h1 id="a" style="line-height:98%;letter-spacing:-.043em">Before the<br>tide turns.</h1>`)
    expect(await values()).toEqual(['98%', '-0.043em'])
    await enter(page, leading, '-2')
    await enter(page, tracking, '3oops')
    expect(await values()).toEqual(['98%', '-0.043em'])
    expect(saved).toEqual([])
    await enter(page, leading, '1.2375')
    await enter(page, tracking, '-.375')
    await expect.poll(values).toEqual(['1.2375', '-0.375px'])
    await page.focus(tracking)
    await page.keyboard.press('ArrowUp')
    await expect.poll(values).toEqual(['1.2375', '-0.275px'])
    await enter(page, tracking, 'normal')
    await page.waitForSelector(tracking + '[placeholder="Normal"]')
    await enter(page, leading, '')
    await expect.poll(values).toEqual(['1.45', ''])
    await expect.poll(() => saved.at(-1)).toContain('letter-spacing: normal')
    expect(await frame.$eval('#a', (el) => el.innerHTML)).toBe('Before the<br>tide turns.')
    expect(await frame.$eval('#a', (el) => (el as HTMLElement).style.lineHeight)).toBe('')
  })

  it('leaves normal untouched until a nudge or scrub, and restores it on Escape', async () => {
    const { page, frame, saved, values } = await open('<p id="a">Last light<br>at sea</p>')
    await page.waitForSelector(leading + '[placeholder="Normal"]')
    await page.waitForSelector(tracking + '[placeholder="Normal"]')
    await page.keyboard.down('Alt')
    await drag(page, leading, 10)
    await page.keyboard.up('Alt')
    const lineHeight = () => frame.$eval('#a', (el) => (el as HTMLElement).style.lineHeight)
    await expect.poll(lineHeight).toBe('1.21')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(lineHeight).toBe('')
    expect(saved).toEqual([])
    await page.focus(tracking)
    await page.keyboard.press('ArrowDown')
    await expect.poll(values).toEqual(['', '-0.1px'])
  })

  it('previews fine tracking, cancels and undoes a multi-layer drag in one step', async () => {
    const { page, frame, saved } = await open(
      `<h1 id="a" style="line-height:1.04;letter-spacing:-.04em">Weather</h1>
       <p id="b" style="line-height:125%;letter-spacing:-.04em">At sea</p>`,
      true,
    )
    await page.waitForSelector(leading + '[placeholder="Mixed"]')
    const spacing = () => frame.$$eval('#a,#b', (els) => els.map((el) => (el as HTMLElement).style.letterSpacing))
    await drag(page, tracking, -12)
    await expect.poll(spacing).toEqual(['-0.052em', '-0.052em'])
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(spacing).toEqual(['-0.04em', '-0.04em'])
    expect(saved).toEqual([])
    await drag(page, tracking, 10)
    await expect.poll(spacing).toEqual(['-0.03em', '-0.03em'])
    expect(saved).toEqual([])
    await page.mouse.up()
    await expect.poll(() => saved.length).toBe(1)
    await page.evaluate(() => window.elementPanelHarness.undo())
    await expect.poll(spacing).toEqual(['-0.04em', '-0.04em'])
    await enter(page, leading, '1.175')
    await expect
      .poll(() => frame.$$eval('#a,#b', (els) => els.map((el) => (el as HTMLElement).style.lineHeight)))
      .toEqual(['1.175', '1.175'])
  })

  it('resolves mixed runs without flattening the editable markup', async () => {
    const { page, frame, values } = await open(
      `<p id="a">Last light, <em style="letter-spacing:1px;line-height:2;color:red">at sea</em>.</p>`,
    )
    await page.waitForSelector(leading + '[placeholder="Mixed"]')
    await page.waitForSelector(tracking + '[placeholder="Mixed"]')
    await enter(page, leading, '1.35')
    await enter(page, tracking, '-.015em')
    await expect.poll(values).toEqual(['1.35', '-0.015em'])
    expect(
      await frame.$eval('#a em', (em) => [em.textContent, em.style.color, em.style.lineHeight, em.style.letterSpacing]),
    ).toEqual(['at sea', 'red', '', ''])
  })

  it('respects a range in a paragraph and keeps its token separate from the rest of the text', async () => {
    const { page, frame } = await open(
      `<style>:root{--tracking-body:.025em}</style>
       <p id="a" style="margin:0;font:20px/1.5 Georgia;letter-spacing:var(--tracking-body)">Last light <em style="letter-spacing:1px">at sea</em></p>`,
    )
    await page.evaluate(() => {
      const fixture = window as unknown as { elementPanelHarness: { tokens: (tokens: DesignToken[]) => void } }
      fixture.elementPanelHarness.tokens([
        {
          name: '--tracking-body',
          type: 'letterSpacing',
          value: '.025em',
          order: 0,
          updatedAt: 0,
          updatedBy: 'Tester',
        },
      ])
    })
    await page.waitForSelector(tracking + '[placeholder="Mixed"]')
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ type: 'tondo:edit', on: true, x: 20, y: 20 }, '*'),
    )
    await frame.waitForSelector('#a[contenteditable]')
    await frame.evaluate(() => {
      const first = document.querySelector('#a')!.firstChild!
      getSelection()!.setBaseAndExtent(first, 0, first, 4)
    })
    await (await page.waitForSelector('[aria-label="Detach from tracking-body"]'))!.click()
    await frame.waitForSelector('#a span')
    expect(await frame.$eval('#a span', (el) => [el.textContent, el.style.letterSpacing])).toEqual(['Last', '0.025em'])
    expect(await frame.$eval('#a', (el) => (el as HTMLElement).style.letterSpacing)).toBe('var(--tracking-body)')
    expect(await frame.$eval('#a em', (el) => el.style.letterSpacing)).toBe('1px')
  })

  it('binds only matching tokens and detaches to their relative literals', async () => {
    const { page, frame, values } = await open(`<style>:root{--leading-body:1.425;--tracking-body:-.021em}</style>
      <p id="a" style="letter-spacing:var(--tracking-body)">In the distance</p>`)
    await page.evaluate(() => {
      const fixture = window as unknown as { elementPanelHarness: { tokens: (tokens: DesignToken[]) => void } }
      const meta = { updatedAt: 0, updatedBy: 'Tester' }
      fixture.elementPanelHarness.tokens([
        { ...meta, name: '--leading-body', type: 'lineHeight', value: '1.425', order: 0 },
        { ...meta, name: '--tracking-body', type: 'letterSpacing', value: '-.021em', order: 1 },
      ])
    })
    await page.waitForSelector('[data-token-chip]')
    await page.click(`[data-field]:has(${leading}) [aria-label="Use a token"]`)
    const popover = '[data-slot="popover-content"]'
    await page.waitForSelector(popover)
    expect(await page.$eval(popover, (el) => el.textContent)).not.toContain('tracking-body')
    await page.click(popover + ' ::-p-text(leading-body)')
    await frame.waitForFunction(
      () => document.querySelector<HTMLElement>('#a')!.style.lineHeight === 'var(--leading-body)',
    )
    for (const token of ['leading-body', 'tracking-body'])
      await (await page.waitForSelector(`[aria-label="Detach from ${token}"]`))!.click()
    await expect.poll(values).toEqual(['1.425', '-0.021em'])
  })
})
