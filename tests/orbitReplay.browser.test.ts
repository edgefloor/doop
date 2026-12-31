import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import { regenerate, type Start, type Update } from './replayDrafts.ts'
import { fixtureUrl, pagePerTest } from './browser.ts'
import { composeFrameHtml, type FrameResources } from '../shared/frameCompose.ts'
import { recordRun } from '../server/orbit/replay.ts'

const file = process.env.ORBIT_REPLAY_FILE
const speed = Number(process.env.ORBIT_REPLAY_SPEED ?? 1)
const mobile = process.env.ORBIT_REPLAY_MOBILE === '1'

async function example() {
  const actor = { kind: 'agent' as const, name: 'Doop', color: '#123' }
  const presence = { ...actor, clientId: 'agent:Doop', activeFrameId: null }
  const task = {
    id: 'card',
    agentName: 'Doop',
    queuedBy: 'Tester',
    queuedByUserId: 'u',
    claimedAt: Date.now(),
    startedAt: Date.now(),
    status: 'Create a poster',
    color: '#123',
  }
  const canvas = {
    id: 'c',
    name: 'Poster',
    createdAt: 0,
    updatedAt: 0,
    pages: [{ id: 'one', name: 'Main' }],
    frames: [],
  }
  const events: { kind: string; t: number; data: unknown }[] = []
  const run = recordRun(
    'example',
    { canvas, actor, tasks: [task], feedback: [], presences: [], provider: 'fixture', userId: 'u' },
    async (_, batch) => {
      events.push(...JSON.parse(batch))
    },
  )
  const box = { x: 0, y: 0, width: 320, height: 480, pageId: 'one' }
  run.event('touch', { frameId: null, status: 'Reading the brief…' })
  run.room({ type: 'presence:join', presence: { ...presence, status: 'Reading the brief…' } })
  const observer = run.observe('code_mode', 1)
  observer.push('await tools.create_frame({name:"Poster",x:0,y:0,width:320,height:480,html:"<main>')
  run.room({
    type: 'presence:join',
    presence: { ...presence, upcomingFrames: [{ ...box, label: 'Creating a screen…' }] },
  })
  run.room({
    type: 'frame:created',
    actor,
    frame: {
      ...box,
      id: 'poster',
      name: 'Poster',
      canvasId: 'c',
      html: '<main>Finished</main>',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Doop',
    },
  })
  run.room({ type: 'presence:join', presence })
  run.room({ type: 'task', task: { ...task, endedAt: Date.now() + 1400 } })
  observer.dispose()
  await run.close()
  return events.map((e, i) => ({ ...e, t: [0, 0, 0, 100, 500, 500, 1050, 1051, 1400, 1410, 1450][i] }))
}

describe.skipIf(!findBrowserPath() && !file)('Orbit recording', () => {
  // The entire recording plays inside one evaluate call. Keep its browser
  // connection alive for the same duration as the file replay test.
  const timeout = file ? 3_600_000 : 30000
  const pages = pagePerTest(file ? { protocolTimeout: timeout } : {})
  it.each(file ? [process.env.ORBIT_REPLAY_MODE ?? 'recorded'] : ['recorded', 'current'])(
    'plays %s progress through the editor without running recorded tools',
    async (mode) => {
      if (mode !== 'current' && mode !== 'recorded') throw new Error('Expected recorded or current mode')
      const events = JSON.parse(file ? await readFile(file, 'utf8') : JSON.stringify(await example()))
      const start: Start = events[0]?.data
      const duration: number = events.at(-1)?.t
      if (
        events[0]?.kind !== 'start' ||
        start.version !== 1 ||
        !['end', 'incomplete'].includes(events.at(-1)?.kind) ||
        !Number.isFinite(duration) ||
        !Number.isFinite(speed) ||
        speed <= 0
      )
        throw new Error('Invalid recording or playback speed')
      const messages: Update[] =
        mode === 'current' ? regenerate(start, events) : events.filter((e: { kind: string }) => e.kind === 'room')
      // Phones request JPEGs from the application. Render the recorded revision
      // locally, with no network or script execution, rather than returning a
      // missing image or the newest revision ahead of its room event.
      const previews = new Map<string, Uint8Array>()
      if (mobile) {
        const preview = await pages.open()
        await preview.setJavaScriptEnabled(false)
        await preview.setRequestInterception(true)
        preview.on('request', (req) => void req.abort())
        const { canvas } = start.init
        const resources: FrameResources = {
          tokens: canvas.tokens ?? [],
          themes: canvas.tokenThemes ?? [],
          components: canvas.components ?? [],
        }
        for (const { data } of messages) {
          if (data.type === 'tokens') {
            resources.tokens = data.tokens
            resources.themes = data.themes
          }
          if (data.type === 'component') {
            const rest = resources.components.filter((c) => c.id !== data.id)
            resources.components = data.component ? [...rest, data.component] : rest
          }
          if (data.type !== 'frame:created' && data.type !== 'frame:updated') continue
          const { id, html, width, height, updatedAt } = data.frame
          if (!html || !(width > 0 && height > 0) || Math.max(width, height) > 8192) continue
          const scale = Math.min(1, 1024 / Math.max(width, height))
          await preview.setViewport({ width: Math.ceil(width), height: Math.ceil(height), deviceScaleFactor: scale })
          await preview.setContent(composeFrameHtml(html, resources), { waitUntil: 'domcontentloaded' })
          previews.set('/i/' + id + '.jpg?v=' + updatedAt, await preview.screenshot({ type: 'jpeg' }))
        }
        await preview.close()
      }
      const page = await pages.open()
      const errors: unknown[] = []
      page.on('pageerror', (e) => errors.push(e))
      await page.setViewport(
        mobile
          ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
          : { width: 1440, height: 900 },
      )
      const url = new URL(fixtureUrl('canvasPage.html'))
      url.searchParams.set('fixtureCanvasId', start.init.canvas.id)
      url.searchParams.set('fixtureUserId', start.userId)
      if (start.placement) url.searchParams.set('page', start.placement.pageId)
      await page.setRequestInterception(true)
      page.on('request', (req) => {
        const target = new URL(req.url())
        if (target.origin !== url.origin || req.method() !== 'GET') return void req.abort()
        const path = target.pathname
        if (target.searchParams.get('preview') === 'stage') {
          const body = previews.get(path + '?v=' + target.searchParams.get('v'))
          return void (body ? req.respond({ contentType: 'image/jpeg', body }) : req.abort())
        }
        if (!path.startsWith('/api/')) return void req.continue()
        const body =
          path === '/api/auth/get-session'
            ? {
                user: { id: start.userId, name: 'Tester', email: 'tester@test.dev' },
                session: { id: 's', userId: start.userId },
              }
            : path.endsWith('/fonts')
              ? []
              : path === '/api/me/onboarding'
                ? { profile: { role: null, intent: null } }
                : {}
        void req.respond({ contentType: 'application/json', body: JSON.stringify(body) })
      })
      await page.evaluateOnNewDocument(() => {
        window.room = { sent: [], deliver() {}, drop() {} }
        Object.defineProperty(window, 'WebSocket', {
          value: class {
            static OPEN = 1
            readyState = 0
            onopen?: () => void
            onmessage?: (event: { data: string }) => void
            constructor() {
              window.room.deliver = (msg) => this.onmessage?.({ data: JSON.stringify(msg) })
              setTimeout(() => {
                this.readyState = 1
                this.onopen?.()
              })
            }
            send(data: string) {
              window.room.sent.push(JSON.parse(data))
            }
            close() {
              this.readyState = 3
            }
          },
        })
      })
      await page.goto(url.href)
      await page.waitForFunction(() => window.room.sent.some((m) => m.type === 'join'))
      // Only the editor's init and room messages cross into the page.
      const folder = file && (await mkdtemp(join(tmpdir(), 'tondo-replay-')))
      const shots = !!folder && process.env.ORBIT_REPLAY_SHOTS !== '0'
      if (shots)
        await page.exposeFunction('saveReplayShot', async (t: number) => {
          if (!Number.isSafeInteger(t) || t < 0) return
          await page.screenshot({ path: join(folder, String(t).padStart(9, '0') + '.png') as `${string}.png` })
        })
      const { timeline, paints, longestFrame } = await page.evaluate(
        async ({ init, started, messages, duration, speed, shots }) => {
          const offset = Date.now() - started
          function shift(work: object) {
            for (const [field, value] of Object.entries(work))
              if (
                typeof value === 'number' &&
                ['startedAt', 'claimedAt', 'endedAt', 'completedAt', 'failedAt', 'runStartedAt'].includes(field)
              )
                Object.assign(work, { [field]: value + offset })
          }
          init.tasks.forEach(shift)
          init.feedback.forEach(shift)
          window.room.deliver(init)
          const changes: { t: number; state: string }[] = []
          let pending: Promise<void> | undefined
          let lastShot = -Infinity
          let last = ''
          const origin = performance.now()
          let lastPaint = origin
          let longestFrame = { t: 0, ms: 0 }
          const paints: { id: string; sent: number; visible: number; clientMs: number }[] = []
          let index = 0
          let sentIndex = 0
          do {
            const now = Math.round((performance.now() - origin) * speed)
            while (index < messages.length && messages[index]!.t <= now) {
              const msg = messages[index++]!.data
              if (msg.type === 'task') shift(msg.task)
              if (msg.type === 'feedback') shift(msg.feedback)
              if (msg.type === 'frame:created' || msg.type === 'frame:updated') msg.receipt = String(index - 1)
              window.room.deliver(msg)
            }
            await new Promise(requestAnimationFrame)
            const paint = performance.now()
            const t = Math.round((paint - origin) * speed)
            if (paint - lastPaint > longestFrame.ms) longestFrame = { t, ms: Math.round(paint - lastPaint) }
            lastPaint = paint
            while (sentIndex < window.room.sent.length) {
              const reply = window.room.sent[sentIndex++]!
              if (reply.type !== 'frame:rendered') continue
              const update = messages[Number(reply.receipt)]!
              if (update.data.type === 'frame:created' || update.data.type === 'frame:updated')
                paints.push({ id: update.data.frame.id, sent: update.t, visible: t, clientMs: reply.clientMs })
            }
            const text = (s: string) => document.querySelector(s)?.textContent
            const draft = document.querySelector<HTMLCanvasElement>('[data-agent-drafts]')
            const state = JSON.stringify({
              centered: text('[data-empty-page-activity]'),
              compact: text('[data-compact-activity]'),
              chat: text('[data-chat-activity]'),
              draft: draft?.getAttribute('aria-label'),
              layer: !!draft?.width,
              reserved: document.querySelectorAll('[data-agent-draft]').length,
              frames: window.canvasPageHarness.frameIds().length,
              cursor: document.querySelector('[data-agent-cursor]')?.getAttribute('data-agent-cursor'),
              cursorVisible: (() => {
                const r = document.querySelector('[data-agent-cursor]')?.getBoundingClientRect()
                return !!r && r.left >= 0 && r.left < innerWidth && r.top >= 0 && r.top < innerHeight
              })(),
              cursorPosition: document.querySelector<HTMLElement>('[data-agent-cursor]')?.style.translate,
            })
            if (last !== state) {
              changes.push({ t, state })
              last = state
            }
            if (shots && !pending && changes.at(-1)!.t > lastShot && t - lastShot > 250 * speed) {
              lastShot = t
              pending = (window as Window & typeof globalThis & { saveReplayShot: (t: number) => Promise<void> })
                .saveReplayShot(t)
                .finally(() => {
                  pending = undefined
                })
            }
          } while (performance.now() - origin < duration / speed + 900)
          await pending
          return { timeline: changes.map(({ t, state }) => ({ t, ...JSON.parse(state) })), paints, longestFrame }
        },
        { init: start.init, started: start.started, messages, duration, speed, shots },
      )
      if (folder) {
        await writeFile(
          join(folder, 'timeline.json'),
          JSON.stringify(
            {
              mode,
              speed,
              mobile,
              duration,
              complete: events.at(-1).kind === 'end',
              cold: start.cold,
              localPreviews: previews.size,
              shots,
              longestFrame,
              errors: errors.map((e) => String(e).slice(0, 300)),
              plans: messages.flatMap(({ t, data }) =>
                data.type === 'presence:join' && data.presence.upcomingFrames?.length
                  ? [{ t, boxes: data.presence.upcomingFrames }]
                  : [],
              ),
              paints,
              timeline,
            },
            null,
            2,
          ),
          { mode: 0o600 },
        )
        process.stdout.write('Private Orbit playback ' + folder + '\n')
      } else {
        expect(timeline.some((s) => s.centered === 'Reading the brief…')).toBe(true)
        expect(timeline.some((s) => s.layer && s.draft === 'Creating a screen…' && !s.centered)).toBe(true)
        expect(timeline.at(-1)).toMatchObject({ frames: 1, layer: false })
        expect(paints.map((p) => p.id)).toContain('poster')
      }
      expect(errors).toHaveLength(0)
    },
    timeout,
  )
})
