import { readFile } from 'node:fs/promises'
import type { Page } from 'puppeteer-core'
import type { z } from 'zod'
import type { Canvas } from '../shared/types.ts'
import { MAX_PROTO_DURATION } from '../shared/prototype.ts'
import type { TOOL_SHAPES } from './agentToolShapes.ts'
import { renderStamp, stampCurrent, type RenderStamp } from './styleVersion.ts'
import { resourcesOf, stampRender } from './frameCompose.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import { openIsolatedPage } from './screenshot.ts'

type Input = z.output<z.ZodObject<typeof TOOL_SHAPES.test_prototype>>
const origin = 'https://prototype.invalid'
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', html: 'text/html' }

// Serve only the packaged player in an ephemeral Chromium context. No user
// cookies, localhost, network, file paths from a design, or production login.
async function loadPlayer(page: Page, dist: URL) {
  await page.setBypassServiceWorker(true)
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = new URL(request.url())
    const file = url.pathname.slice(1)
    if (url.origin !== origin || (file !== 'prototype-check.html' && !/^assets\/[\w.-]+\.(js|css|woff2)$/.test(file))) {
      void request.abort().catch(() => {})
      return
    }
    const ext = file.split('.').pop() as keyof typeof types
    void readFile(new URL(file, dist))
      .then((body) =>
        request.respond({
          body,
          contentType: types[ext],
          headers: {
            'content-security-policy':
              "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src 'self' data:; frame-src 'self' about:; form-action 'none'; base-uri 'none'",
          },
        }),
      )
      .catch(() => request.abort().catch(() => {}))
  })
  await page.goto(origin + '/prototype-check.html', { waitUntil: 'load', timeout: 5000 })
}

export type PrototypeFailure = {
  stage: 'frame' | 'snapshot' | 'expect' | 'fill' | 'player' | 'playback' | 'timeout' | 'stale'
  step?: number
}

export class PrototypeCheckError extends Error {
  readonly failure: PrototypeFailure
  constructor(message: string, failure: PrototypeFailure, cause?: unknown) {
    super(message, { cause })
    this.failure = failure
  }
}

export async function testPrototype(
  canvas: Canvas,
  { steps }: Input,
  dist = new URL('../dist/', import.meta.url),
  signal?: AbortSignal,
) {
  if (steps.at(-1)?.action !== 'expect')
    throw new PrototypeCheckError('End the flow with an expect step on the resulting screen.', {
      stage: 'expect',
      step: steps.length,
    })
  const missing = steps.findIndex((s) => s.action === 'fill' && s.value === undefined)
  if (missing >= 0)
    throw new PrototypeCheckError('Supply value for fill at step ' + (missing + 1), {
      stage: 'fill',
      step: missing + 1,
    })
  const ids = new Set(steps.map((s) => s.frame_id))
  const stamps = new Map<string, RenderStamp>()
  const frames = []
  let bytes = 0
  for (const id of ids) {
    const frame = canvas.frames.find((f) => f.id === id && !f.demo)
    if (!frame)
      throw new PrototypeCheckError('Unknown prototype frame: ' + id, {
        stage: 'frame',
        step: steps.findIndex((s) => s.frame_id === id) + 1,
      })
    const { name, x, y, width, height, updatedAt } = frame
    stamps.set(id, stampRender(renderStamp(frame), frame, canvas))
    const html = composeFrameHtml(frame.html, resourcesOf(canvas))
    bytes += Buffer.byteLength(html)
    if (bytes > 12 * 1024 * 1024)
      throw new PrototypeCheckError('Prototype snapshot exceeds 12 MiB. Check a shorter flow.', { stage: 'snapshot' })
    frames.push({
      id,
      name,
      x,
      y,
      width,
      height,
      updatedAt,
      html,
      createdAt: 0,
      updatedBy: '',
      canvasId: 'snapshot',
      pageId: 'flow',
    })
  }
  signal?.throwIfAborted()
  const { page, close } = await openIsolatedPage().catch((cause: unknown) => {
    throw new PrototypeCheckError(
      'Unable to open the isolated prototype player. Check Chromium.',
      { stage: 'player' },
      cause,
    )
  })
  const cancel = () => void close()
  const deadline = AbortSignal.timeout(25000)
  deadline.addEventListener('abort', cancel)
  signal?.addEventListener('abort', cancel)
  let step = 0
  try {
    signal?.throwIfAborted()
    await page.setViewport({ width: 1440, height: 1000 })
    await loadPlayer(page, dist)
    await page.evaluate((frames) => {
      const play = Reflect.get(window, 'playSnapshot')
      play(
        {
          id: 'snapshot',
          name: 'Prototype',
          pages: [{ id: 'flow', name: 'Flow' }],
          frames,
          createdAt: 0,
          updatedAt: 1,
          role: 'view',
        },
        frames[0]!.id,
      )
    }, frames)
    const observations = []
    for (const { frame_id, selector, action, value } of steps) {
      step++
      // The runtime can accept events before the player finishes moving
      // the iframe. A click at that point can land on the outgoing screen.
      const ready = await page.waitForFunction(
        (id) => {
          const screen = document.querySelector<HTMLIFrameElement>(
            'iframe[data-tondo-proto-frame="' + id + '"][data-playing]',
          )
          if (!screen) return null
          if (screen.closest('[data-proto-role="still"]')) return screen
          const overlay = screen.closest<HTMLElement>('[data-proto-overlay]')
          if (!overlay || overlay.style.opacity !== '1') return null
          return overlay.getAnimations().some((a) => a.pending || a.playState === 'running') ? null : screen
        },
        { timeout: 4000 + MAX_PROTO_DURATION },
        frame_id,
      )
      const node = ready.asElement()
      const frame = await node?.contentFrame()
      if (!node || !frame) throw new Error('Frame unavailable')
      // Use CSS only. Do not interpret Puppeteer query-handler syntax.
      const target = await frame.waitForFunction(
        (selector, expected) => {
          const el = document.querySelector(selector)
          if (
            !(el instanceof HTMLElement || el instanceof SVGElement) ||
            !el.getClientRects().length ||
            getComputedStyle(el).visibility === 'hidden'
          )
            return false
          const text =
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
              ? el.value
              : el instanceof HTMLElement
                ? el.innerText
                : el.textContent
          return expected === undefined || text?.trim() === expected ? el : false
        },
        { timeout: 2500 },
        selector,
        action === 'expect' ? value : undefined,
      )
      const el = target.asElement() as import('puppeteer-core').ElementHandle<Element> | null
      if (!el) throw new Error('Missing element')
      if (action === 'click') {
        await el.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }))
        const point = await el.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          const x = rect.x + rect.width / 2,
            y = rect.y + rect.height / 2
          if (!el.contains(document.elementFromPoint(x, y))) throw new Error('Covered target')
          return { x: x / innerWidth, y: y / innerHeight }
        })
        const box = await node.boundingBox()
        if (!box) throw new Error('Missing screen')
        await page.mouse.click(box.x + point.x * box.width, box.y + point.y * box.height)
      }
      if (action === 'fill') {
        if (value === undefined) throw new Error('Missing value')
        await el.evaluate((el, value) => {
          if (
            !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
            el.type === 'file' ||
            el.disabled ||
            el.readOnly
          )
            throw new Error('Not editable')
          el.value = value
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        }, value)
      }
      if (action === 'expect')
        observations.push({
          step,
          frame_id,
          text: await el.evaluate((el) =>
            (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
              ? el.value
              : el instanceof HTMLElement
                ? el.innerText
                : (el.textContent ?? '')
            )
              .trim()
              .slice(0, 320),
          ),
        })
      await target.dispose()
      await node.dispose()
    }
    for (const [id, stamp] of stamps) {
      const current = canvas.frames.find((f) => f.id === id)
      if (!current || !stampCurrent(current, stamp))
        throw new PrototypeCheckError('Screens changed during playback. Retry.', { stage: 'stale' })
    }
    const played = ids.size > 1 && steps.some((s) => s.action === 'click') ? stamps : undefined
    return { data: { passed: true, steps: step, observations, network: 'offline' }, played }
  } catch (error) {
    signal?.throwIfAborted()
    if (deadline.aborted)
      throw new PrototypeCheckError('Prototype check timed out at step ' + step, { stage: 'timeout', step }, error)
    if (!step)
      throw new PrototypeCheckError(
        'Unable to load the isolated prototype player. Build the web client and check Chromium.',
        { stage: 'player' },
        error,
      )
    if (error instanceof PrototypeCheckError) throw error
    const failed = steps[step - 1]!
    throw new PrototypeCheckError(
      'Prototype check failed at step ' +
        step +
        ' (' +
        failed.action +
        ' on ' +
        failed.frame_id +
        '). Check the active screen, visible CSS selector and expected value.',
      { stage: 'playback', step },
      error,
    )
  } finally {
    signal?.removeEventListener('abort', cancel)
    deadline.removeEventListener('abort', cancel)
    await close()
  }
}
