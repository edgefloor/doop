import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, freePort, startServer, type Server } from './harness'

// The local model streams either an answer or a real Tondo tool call. All
// storage, task dispatch, history and canvas updates go through the app.
function answer(
  response: ServerResponse,
  result: string | { frame_id: string; old_str: string; new_str: string } | { frame_id: string },
) {
  const text = typeof result === 'string'
  const tool = text ? undefined : 'old_str' in result ? 'edit_frame_html' : 'screenshot_frame'
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'm',
        type: 'message',
        role: 'assistant',
        model: 'fake',
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: text ? { type: 'text', text: '' } : { type: 'tool_use', id: tool, name: tool, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: text
        ? { type: 'text_delta', text: result }
        : { type: 'input_json_delta', partial_json: JSON.stringify(result) },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: text ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  response.end()
}

describe.skipIf(!findBrowserPath())('sending from the canvas composer', () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  let instructions = ''
  let attempts = 0
  // A reviewer can finish the initial conversation with a text-only answer.
  const brief = '@polish Review the night market poster'
  const firstAnswer = 'The poster has an indigo illustration.'
  const followUp = 'Keep the illustration, just calm the typography'
  const secondAnswer = 'The poster now uses a lighter weight.'
  const headline = 'Shorten the spring headline'
  const button = 'Now shorten the button label too'
  let releaseEdit!: () => void
  const firstEdit = new Promise<void>((resolve) => {
    releaseEdit = resolve
  })
  let editContext = ''
  let conversation = ''
  const model = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const messages = body && JSON.parse(body).messages
    const message = messages?.[0]?.content
    const transcript = JSON.stringify(messages) ?? ''
    if (transcript.includes(headline)) {
      const follow = transcript.includes(button)
      const frameId =
        /frame ([\w-]+) \("Spring issue"\)/.exec(String(message))?.[1] ??
        /Frames touched by the original task[^\n]*\n\[\{"id":"([\w-]+)"/.exec(String(messages?.[2]?.content))?.[1]
      if (frameId && !transcript.includes('tool_result')) {
        if (follow) editContext = transcript
        else await firstEdit
        answer(
          response,
          follow
            ? { frame_id: frameId, old_str: 'Explore the issue', new_str: 'Read it' }
            : { frame_id: frameId, old_str: 'First light after the winter thaw', new_str: 'After the thaw' },
        )
        return
      }
      if (frameId && !transcript.includes('"name":"screenshot_frame"')) {
        answer(response, { frame_id: frameId })
        return
      }
      if (frameId) {
        answer(response, follow ? 'Updated the button.' : 'Updated the headline.')
        return
      }
    }
    // The memory distiller also sees completed feedback but has no chat history.
    if (body.includes(brief) || (messages?.length > 1 && body.includes(followUp))) {
      conversation = JSON.stringify(messages)
      const text = body.includes(followUp) ? secondAnswer : firstAnswer
      answer(response, text)
      return
    }
    if (typeof message === 'string' && message.includes('Redesign these screens')) {
      instructions = message
      attempts++
    }
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'End of test' } }))
  })

  beforeAll(async () => {
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
    /* the built app in front of the server: the web server needs the backend's port for its
       proxy and the backend needs its origin as BETTER_AUTH_URL, so the port is picked first */
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    server = await startServer({
      PORT: String(port),
      BETTER_AUTH_URL: web.origin,
      TONDO_AGENT_PROVIDER: 'anthropic',
      RESIDENT_TASK_LIMIT: '5',
      ANTHROPIC_API_KEY: 'local-test',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
    })
  }, 60_000)
  afterAll(async () => {
    await server?.stop()
    await web?.close()
    await new Promise<void>((resolve) => model.close(() => resolve()))
  })

  it('resumes the original conversation from a saved follow-up after reload', async () => {
    const owner = await new Client(server).signUp('reply@test.dev', 'Reply Tester')
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    const canvas = await (await owner.post('/api/canvases', { name: 'Poster' })).json()
    const pageId = canvas.pages[0].id
    const savedPages = await owner.put(`/api/canvases/${canvas.id}/pages`, {
      pages: [...canvas.pages, { id: 'archive', name: 'Archive' }],
      expectedPages: canvas.pages,
    })
    expect(savedPages.ok).toBe(true)
    const page = await pages.open()
    await page.setViewport({ width: 1500, height: 900 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(`${web.origin}/c/${canvas.id}`)
    const composer = 'textarea[aria-label="Ask Orbit"]'
    await page.waitForSelector(composer, { visible: true })
    await page.type(composer, brief)
    const saved = page.waitForResponse((response) => response.url().endsWith(`/canvases/${canvas.id}/cards`))
    await page.keyboard.press('Enter')
    const card = await (await saved).json()
    expect(card.context).toEqual({ viewingPageId: pageId })
    expect(card.scope).toBeUndefined()
    const chat = 'section[aria-label="Chat with the agents"]'
    const reply = async (text: string) => {
      await page.type('textarea[aria-label="Reply"]', text)
      const sent = page.waitForResponse((response) => response.url().endsWith('/feedback'))
      await page.keyboard.press('Enter')
      expect(await (await sent).json()).toMatchObject({ taskId: card.id, text })
    }
    await page.waitForSelector(chat + ' button::-p-text(Reply)')
    await page.click(chat + ' button::-p-text(Reply)')
    await reply(followUp)
    await page.waitForSelector(chat + ' ::-p-text(' + secondAnswer + ')')
    await page.reload()
    await page.waitForSelector(chat + ' ::-p-text(' + secondAnswer + ')')
    const replies = await page.$$(chat + ' button::-p-text(Reply)')
    expect(replies).toHaveLength(2)
    await replies[1]!.click()
    await reply('What did we change?')
    await expect.poll(() => conversation, { timeout: 15_000 }).toContain('What did we change?')
    expect(conversation).toContain(pageId)
    for (const turn of [brief, firstAnswer, followUp, secondAnswer]) expect(conversation).toContain(turn)
  }, 60_000)

  it('edits an existing frame twice through Continue without selecting or appending unrelated designs', async () => {
    const owner = await new Client(server).signUp('spring@test.dev', 'Mira')
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    const canvas = await (await owner.post('/api/canvases', { name: 'Fieldwork' })).json()
    const frame = await (
      await owner.post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Spring issue',
        width: 720,
        height: 480,
        html: '<h1>First light after the winter thaw</h1><button>Explore the issue</button>',
      })
    ).json()
    const other = await (
      await owner.post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Winter issue',
        width: 400,
        height: 600,
        html: '<h1>First light after the winter thaw</h1>',
      })
    ).json()
    const page = await pages.open()
    await page.setViewport({ width: 1500, height: 900 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(`${web.origin}/c/${canvas.id}`)
    const choose = '::-p-aria([name="Choose a frame to edit"][role="button"])'
    await page.waitForSelector(choose)
    await page.focus(choose)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[role=menuitem]::-p-text(Spring issue)')
    await page.keyboard.press('s')
    await page.waitForFunction(() => document.activeElement?.textContent?.startsWith('Spring issue'))
    await page.keyboard.press('Enter')
    const composer = 'textarea[aria-label="Ask Orbit"]'
    await page.waitForSelector('[aria-label="Remove frame scope"]')
    await expect.poll(() => page.$eval(composer, (el) => el === document.activeElement)).toBe(true)
    // Hold the model before its first edit. A chat request on an existing
    // board must be visible even when there will never be a new frame.
    let card: { id: string; scope: unknown }
    try {
      await page.type(composer, headline)
      const saved = page.waitForResponse((response) => response.url().endsWith(`/canvases/${canvas.id}/cards`))
      await page.keyboard.press('Enter')
      card = await (await saved).json()
      expect(card.scope).toEqual({ frameId: frame.id })
      await page.waitForSelector('[data-chat-activity="working"] canvas', { visible: true, timeout: 5000 })
      await page.waitForSelector('[data-compact-activity="Doop"]', { visible: true, timeout: 5000 })
      expect(await page.$('[data-empty-page-activity]')).toBeNull()
    } finally {
      releaseEdit()
    }
    const resume = 'button::-p-text(Continue · Spring issue)'
    await page.waitForSelector(resume, { visible: true, timeout: 25_000 })
    expect(await page.$('[aria-label="Remove frame scope"]')).toBeNull()
    const human = await (
      await owner.patch(`/api/frames/${frame.id}`, {
        html: '<h1>After the thaw · March</h1><button>Explore the issue</button>',
      })
    ).json()
    await page.type(composer, button)
    await page.click(resume)
    const reply = 'textarea[aria-label="Reply"]'
    await page.waitForSelector(reply)
    expect(await page.$eval(reply, (el) => (el as HTMLTextAreaElement).value)).toBe(button)
    const sent = page.waitForResponse((response) => response.url().endsWith('/feedback'))
    await page.keyboard.press('Enter')
    expect(await (await sent).json()).toMatchObject({ taskId: card.id, text: button })
    await page.waitForSelector('section[aria-label="Chat with the agents"] ::-p-text(Updated the button.)')
    expect(editContext).toContain('Updated the headline.')
    expect(editContext).toContain(frame.id)
    expect(editContext).toContain(new Date(human.updatedAt).toISOString())
    expect(editContext).not.toContain(other.id)
    const stored = await (await owner.get(`/api/canvases/${canvas.id}`)).json()
    expect(stored.frames).toHaveLength(2)
    expect(stored.frames).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: frame.id, html: expect.stringMatching(/After the thaw · March.*Read it/s) }),
        expect.objectContaining({ id: other.id, html: other.html }),
      ]),
    )
  }, 60_000)

  it('sends the three selected frames and retries the same failed card on a second Send', async () => {
    /* straight to the server, not through the web server: that listens on `localhost`, which is
       only ::1 on Linux, and Node's fetch of `localhost` goes to 127.0.0.1. The session cookie is
       the host's, whatever the port, so the page on the web server still carries it. */
    const owner = await new Client(server).signUp('scope@test.dev', 'Scope Tester')
    /* a fresh account is asked the onboarding questions over its first canvas,
       and that modal's overlay would take the first click meant for a layer row */
    await owner.put('/api/me/onboarding', { role: null, intent: null })
    const canvas = await (await owner.post('/api/canvases', { name: 'Scope test' })).json()
    const ids: string[] = []
    for (const name of ['Home', 'Pricing', 'Account', 'Unselected']) {
      const frame = await (
        await owner.post(`/api/canvases/${canvas.id}/frames`, { name, width: 200, height: 100 })
      ).json()
      ids.push(frame.id)
    }
    const selected = ids.slice(0, 3)
    const page = await pages.open()
    await page.setViewport({ width: 1500, height: 900 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(`${web.origin}/c/${canvas.id}`)
    const row = (id: string) => `[data-row-key="${id}"]`
    await page.waitForSelector(row(selected[0]!))
    await page.click(row(selected[0]!))
    await page.keyboard.down('Meta')
    for (const id of selected.slice(1)) await page.click(row(id))
    await page.keyboard.up('Meta')
    await page.keyboard.press('/')
    const composer = 'textarea[aria-label="Ask Orbit"]'
    await page.waitForSelector(composer, { visible: true })
    await page.click(composer)
    await page.type(composer, 'Redesign these screens')
    const saved = page.waitForResponse(
      (r) => r.url().endsWith(`/canvases/${canvas.id}/cards`) && r.request().method() === 'POST',
    )
    await page.click('button[aria-label=Send]')
    const card = await (await saved).json()
    await expect.poll(() => instructions, { timeout: 15_000 }).toContain('Redesign these screens')
    const cardInstructions = instructions.split('\n\n')[0]!
    expect([...cardInstructions.matchAll(/frame ([\w-]+) \("/g)].map((match) => match[1])).toEqual(selected)
    expect(cardInstructions).not.toContain(ids[3]!)
    expect(instructions).not.toContain(ids[3]!)
    expect(instructions).not.toContain('Deliver TWO new frames')

    /* the scope as stored, once the server's writes have landed */
    await server.settleWrites()
    const rows = await server.sql(`SELECT scope FROM tasks WHERE id = '${String(card.id).replaceAll("'", "''")}'`)
    expect(rows).toHaveLength(1)
    expect(JSON.parse(String(rows[0]?.scope ?? 'null'))).toEqual({
      frameId: selected[2],
      additionalTargets: selected.slice(0, 2).map((frameId) => ({ frameId })),
    })

    /* The local model refused the first attempt. Resend through the composer,
       leaving the Retry button untouched. The model must receive a second call. */
    await page.waitForSelector('button::-p-text(Retry)', { visible: true })
    await page.click(composer)
    await page.type(composer, 'Redesign these screens')
    await page.waitForSelector('button[aria-label=Send]:enabled')
    const resent = page.waitForResponse(
      (r) => r.url().endsWith(`/canvases/${canvas.id}/cards`) && r.request().method() === 'POST',
    )
    await page.keyboard.press('Enter')
    expect(await (await resent).json()).toMatchObject({ id: card.id, submission: 'retry' })
    await expect.poll(() => attempts, { timeout: 15_000 }).toBe(2)
  }, 60_000)
})
