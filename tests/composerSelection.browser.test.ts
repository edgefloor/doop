import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { Client, freePort, startServer, type Server } from './harness'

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
  let conversation = ''
  const model = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const messages = body && JSON.parse(body).messages
    const message = messages?.[0]?.content
    // The memory distiller also sees completed feedback but has no chat history.
    if (body.includes(brief) || (messages?.length > 1 && body.includes(followUp))) {
      conversation = JSON.stringify(messages)
      const text = body.includes(followUp) ? secondAnswer : firstAnswer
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
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      response.end()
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
    for (const turn of [brief, firstAnswer, followUp, secondAnswer]) expect(conversation).toContain(turn)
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
