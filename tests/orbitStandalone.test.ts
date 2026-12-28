import { expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { Orbit, connectMcp } from '../packages/orbit/src/index.ts'

it('runs a standalone conversation against Chat Completions and only the selected MCP tools', async ({
  onTestFinished,
}) => {
  const modelUrl = 'http://localhost/model'
  const mcpUrl = 'http://localhost/mcp'
  const writes: string[] = []
  const turns: unknown[][] = []
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init)
    if (req.url === mcpUrl) {
      expect(req.headers.get('authorization')).toBe('Bearer mcp-token')
      if (req.method === 'GET') return new Response(null, { status: 405 })
      const server = new McpServer({ name: 'test', version: '1' })
      server.registerTool('edit', { inputSchema: { name: z.string() } }, ({ name }) => {
        writes.push(name)
        return { content: [{ type: 'text', text: JSON.stringify({ saved: name }) }] }
      })
      server.registerTool('private_tool', {}, () => {
        throw new Error('unavailable')
      })
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      onTestFinished(() => server.close())
      return transport.handleRequest(req)
    }
    expect(req.url).toBe(modelUrl)
    expect(req.headers.get('authorization')).toBe('Bearer model-key')
    const body = await req.json()
    expect(body.model).toBe('local')
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['edit', 'code_mode'])
    turns.push(body.messages)
    const message =
      turns.length === 1
        ? {
            tool_calls: [
              {
                id: 'tool-1',
                type: 'function',
                function: {
                  name: 'code_mode',
                  arguments: JSON.stringify({
                    code: "if ('private_tool' in tools) throw Error(); return (await tools.edit({name:'Title'})).saved",
                  }),
                },
              },
            ],
          }
        : { content: turns.length === 2 ? 'Saved' : 'Title' }
    return Response.json({ choices: [{ message }] })
  })
  onTestFinished(() => send.mockRestore())
  const mcp = await connectMcp({ url: mcpUrl, token: 'mcp-token', tools: ['edit'] })
  onTestFinished(() => mcp.close())
  const agent = new Orbit({ ...mcp, url: modelUrl, model: 'local', apiKey: 'model-key' })
  const run = agent.run('Rename it')
  await expect(agent.run('Overlap')).rejects.toThrow('already running')
  expect(await run).toMatchObject({ text: 'Saved', turns: 2, stop: 'complete' })
  expect(turns[1]?.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'tool-1', content: '"Title"' })
  expect((await agent.run('What name?')).text).toBe('Title')
  expect(turns[2]?.slice(-2)).toEqual([
    { role: 'assistant', content: 'Saved' },
    { role: 'user', content: 'What name?' },
  ])
  expect(writes).toEqual(['Title'])
  expect(JSON.stringify(agent.history)).not.toMatch(/model-key|mcp-token/)
})

it('retains the routing key on resumed turns without sending it to arbitrary chat servers', async ({
  onTestFinished,
}) => {
  const keys: (string | undefined)[] = []
  const usage: unknown[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    keys.push(JSON.parse(String(init?.body)).prompt_cache_key)
    return Response.json({
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 8000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 7200 } },
    })
  })
  onTestFinished(() => fetch.mockRestore())
  const options = {
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-6.3-astra',
    codeMode: false as const,
  }
  const first = new Orbit({
    ...options,
    onTurn(turn) {
      usage.push(turn.usage)
    },
  })
  await first.run('One')
  await first.run('Two')
  const history = JSON.parse(JSON.stringify(first.history))
  await new Orbit({ ...options, history }).run('Three')
  await new Orbit(options).run('Unrelated')
  await new Orbit({ ...options, url: 'https://custom.example/v1/chat/completions' }).run('Local')
  await new Orbit({ ...options, promptCache: false }).run('Disabled')
  expect(keys[0]).toBeTruthy()
  expect(keys.slice(0, 3)).toEqual([keys[0], keys[0], keys[0]])
  expect(keys[3]).not.toBe(keys[0])
  expect(keys.slice(4)).toEqual([undefined, undefined])
  expect(usage[1]).toEqual({ inputTokens: 8000, cachedInputTokens: 7200, outputTokens: 10 })
  expect(JSON.stringify(history.messages)).not.toContain('cachedInputTokens')
})

it.for(['deadline', 'caller'])(
  'interrupts a pending chat request on %s and resumes with the same key',
  async (cause, { onTestFinished }) => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const controller = new AbortController()
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (_url, init) => {
        const signal = init!.signal!
        return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Done' } }] }))
    onTestFinished(() => send.mockRestore())
    const agent = new Orbit({ url: 'http://localhost/model', model: 'local', promptCache: 'key', codeMode: false })
    const run = agent.run('Continue', controller.signal, Date.now() + 500)
    const signal = send.mock.calls[0]![1]!.signal!
    expect(signal.aborted).toBe(false)
    const reason = new Error('caller stopped')
    if (cause === 'caller') controller.abort(reason)
    else await vi.advanceTimersByTimeAsync(500)
    expect(signal.aborted).toBe(true)
    if (cause === 'caller') expect(signal.reason).toBe(reason)
    else expect(controller.signal.aborted).toBe(false)
    expect(await run).toMatchObject({ stop: cause === 'caller' ? 'aborted' : 'limit', turns: 0, text: '' })
    expect(vi.getTimerCount()).toBe(0)
    expect(agent.history.messages).toEqual([{ role: 'user', content: 'Continue' }])
    expect(await agent.run()).toMatchObject({ stop: 'complete', text: 'Done' })
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).prompt_cache_key)).toEqual([
      agent.history.cacheKey,
      agent.history.cacheKey,
    ])
  },
)
