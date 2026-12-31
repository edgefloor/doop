import { afterEach, describe, expect, it, vi } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import {
  _internal,
  AGENT_MODELS,
  azureResponsesUrl,
  isKnownModel,
  ModelUnavailableError,
  responseError,
  ResponsesSession,
} from '../server/openaiAgent.ts'
import { runSession } from '../packages/orbit/index.ts'
import { orbitModel } from '../server/agentModel.ts'
import { parseAuthCode } from '../server/modelAccounts.ts'

/**
 * The Orbit loop is written against Anthropic's message shape. When a run
 * moves onto a user's ChatGPT subscription, every turn goes through this
 * translation — so these tests pin the parts that would silently corrupt a run:
 * tool-call round-tripping and the screenshots the agent verifies its work with.
 */

const { toInput, toTools, fromResponse, toolOutput } = _internal

type Item = { type: string; role?: string; call_id?: string; name?: string; output?: string; content?: unknown[] }

describe('Anthropic messages -> OpenAI Responses input', () => {
  it('round-trips a tool call and its result under one call id', () => {
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: 'Fix the hero spacing.' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'On it.' },
          { type: 'tool_use', id: 'call_42', name: 'edit_frame_html', input: { frame_id: 'f1' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_42', content: 'applied' }] },
    ]
    const items = toInput(messages) as Item[]

    const call = items.find((i) => i.type === 'function_call')
    const output = items.find((i) => i.type === 'function_call_output')
    expect(call?.call_id).toBe('call_42')
    expect(call?.name).toBe('edit_frame_html')
    /* the output must carry the SAME id — OpenAI rejects an unanswered call */
    expect(output?.call_id).toBe('call_42')
    expect(output?.output).toBe('applied')
    expect(items.indexOf(call!)).toBeLessThan(items.indexOf(output!))
  })

  it('keeps screenshots interleaved with their captions in the tool result', () => {
    const messages: Anthropic.MessageParam[] = [
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_7',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
              { type: 'text', text: 'frame rendered' },
            ],
          },
        ],
      },
    ]
    const items = toInput(messages) as Item[]

    expect(items).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_7',
        output: [
          { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' },
          { type: 'input_text', text: 'frame rendered' },
        ],
      },
    ])
  })

  it('marks failed tool results as errors so the model can recover', () => {
    const flat = toolOutput({
      type: 'tool_result',
      tool_use_id: 'call_9',
      is_error: true,
      content: '"find" text not found',
    })
    expect(flat).toBe('Error: "find" text not found')
  })

  it('keeps each tool schema intact', () => {
    const tools = toTools([
      {
        name: 'screenshot_frame',
        description: 'Render a frame',
        input_schema: { type: 'object', properties: { frame_id: { type: 'string' } }, required: ['frame_id'] },
      },
    ]) as { type: string; name: string; parameters: unknown }[]
    expect(tools[0]?.type).toBe('function')
    expect(tools[0]?.name).toBe('screenshot_frame')
    expect(tools[0]?.parameters).toEqual({
      type: 'object',
      properties: { frame_id: { type: 'string' } },
      required: ['frame_id'],
    })
  })
})

describe('OpenAI Responses output -> Anthropic blocks', () => {
  it('reads text and tool calls, and reports tool_use', () => {
    const result = fromResponse({
      status: 'completed',
      output: [
        { type: 'reasoning', id: 'rs_1' },
        { type: 'message', content: [{ type: 'output_text', text: 'Tightening the hero.' }] },
        { type: 'function_call', call_id: 'call_3', name: 'set_status', arguments: '{"status":"Fixing hero"}' },
      ],
    })
    expect(result.stop_reason).toBe('tool_use')
    expect(result.content).toEqual([
      { type: 'text', text: 'Tightening the hero.' },
      { type: 'tool_use', id: 'call_3', name: 'set_status', input: { status: 'Fixing hero' } },
    ])
  })

  it('surfaces a truncated response as max_tokens so the loop can nudge', () => {
    const result = fromResponse({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'partial' }] }],
    })
    expect(result.stop_reason).toBe('max_tokens')
  })

  it('surfaces a refusal', () => {
    const result = fromResponse({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }],
    })
    expect(result.stop_reason).toBe('refusal')
  })

  it('treats an empty response as a failure rather than a finished turn', () => {
    expect(() => fromResponse({ status: 'completed', output: [] })).toThrow()
  })

  it('never dispatches a malformed or unfinished write even alongside valid calls', () => {
    const call = { type: 'function_call', name: 'create_frame', call_id: 'write', arguments: '{}', status: 'completed' }
    for (const args of ['{oops', 'null', '42', '[]', '']) {
      expect(() => fromResponse({ output: [{ ...call, arguments: args }] })).toThrow(/tool arguments/)
    }
    expect(() => fromResponse({ output: [{ ...call, status: 'incomplete' }] })).toThrow('Incomplete')
    expect(() =>
      fromResponse({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [call] }),
    ).toThrow('content_filter')
    const truncated = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }
    const incomplete = { ...call, call_id: 'partial', status: 'incomplete' }
    expect(fromResponse({ ...truncated, output: [incomplete] })).toMatchObject({
      stop_reason: 'max_tokens',
      content: [],
    })
    expect(fromResponse({ ...truncated, output: [call, incomplete] }).content).toEqual([
      { type: 'tool_use', name: 'create_frame', id: 'write', input: {} },
    ])
  })

  it.each(['commentary', 'partial_answer'] as const)(
    'continues past %s without injecting a user prompt',
    async (phase) => {
      const { runAgent } = await import('../packages/orbit/index.ts')
      const result = await runAgent({
        prompt: 'Check',
        model: async ({ turn, messages }) => {
          if (turn === 2) expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])
          return fromResponse({
            output: [
              {
                type: 'message',
                phase: turn === 1 ? phase : 'final_answer',
                content: [{ type: 'output_text', text: turn === 1 ? 'Checking' : 'Checked' }],
              },
            ],
          })
        },
      })
      expect(result).toMatchObject({ stop: 'complete', text: 'Checked', turns: 2 })
    },
  )
})

describe('model menu', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('offers the newest of each tier, best first', () => {
    expect(AGENT_MODELS.map((model) => model.id)).toEqual([
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6-luna',
    ])
    expect(isKnownModel('gpt-6.3-astra')).toBe(true)
    expect(isKnownModel('gpt-6')).toBe(false)
  })

  it('defaults to Sol when no override is set, whatever this shell exports', async () => {
    vi.stubEnv('TONDO_AGENT_OPENAI_MODEL', '')
    vi.resetModules()
    const fresh = await import('../server/openaiAgent.ts')
    expect(fresh.DEFAULT_OPENAI_MODEL).toBe('gpt-6.2-sol')
  })

  it('tells a model the account cannot run apart from a dead credential', async () => {
    const noAccess = await responseError(
      new Response(
        JSON.stringify({
          error: {
            message: 'The model `gpt-6-astra` does not exist or you do not have access to it.',
            code: 'model_not_found',
          },
        }),
        { status: 404 },
      ),
      'ChatGPT',
    )
    expect(noAccess).toBeInstanceOf(ModelUnavailableError)
    expect(noAccess.message).toContain('gpt-6-astra')

    const badRequest = await responseError(
      new Response('Invalid value for reasoning.effort', { status: 400 }),
      'OpenAI',
    )
    expect(badRequest).not.toBeInstanceOf(ModelUnavailableError)

    const denied = await responseError(new Response('denied', { status: 401 }), 'OpenAI')
    expect(denied).not.toBeInstanceOf(ModelUnavailableError)
  })
})

describe('OpenAI API-key transport', () => {
  afterEach(() => vi.unstubAllGlobals())

  const done = () =>
    new Response(
      JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      }),
      { status: 200 },
    )
  const turn = {
    system: 'be a designer',
    tools: [],
    messages: [{ role: 'user' as const, content: 'hi' }],
    maxTokens: 4096,
  }
  const account = { userId: 'u', kind: 'openai-key' as const, apiKey: 'sk-test', enabled: true, connectedAt: 0 }

  it('uses the selected subscription model’s live capabilities and carries hosted searches across tool turns', async () => {
    const target = await orbitModel({
      ...account,
      kind: 'chatgpt',
      model: 'gpt-6.3-astra',
      effort: 'high',
      accessToken: 'test',
      refreshToken: 'test',
      expiresAt: Date.now() + 3600000,
    })
    if (!target?.capabilities) throw new Error('Missing subscription model capabilities')
    const requests: { tools: unknown[]; input: unknown[] }[] = []
    const search = {
      type: 'web_search_call',
      id: 'ws',
      status: 'completed',
      action: { type: 'search', query: 'example' },
    }
    const started: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (String(url).includes('/models?'))
        return Response.json({
          models: [
            { slug: 'other', web_search_tool_type: 'text' },
            {
              slug: 'gpt-6.3-astra',
              web_search_tool_type: 'text_and_image',
              context_window: 272000,
              tool_mode: 'code_mode_only',
            },
          ],
        })
      requests.push(JSON.parse(String(init.body)))
      if (requests.length === 4) return done()
      const output =
        requests.length === 1
          ? [search]
          : [{ type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: 'Done' }] }]
      const events = [
        ...output.flatMap((item) => ['added', 'done'].map((step) => ({ type: 'response.output_item.' + step, item }))),
        { type: 'response.completed', response: { status: 'completed' } },
      ]
      return new Response(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''))
    })
    const caps = await target.capabilities(new AbortController().signal)
    expect(caps).toEqual({ webSearch: 'text_and_image', contextWindow: 272000, toolMode: 'code_mode_only' })
    const result = await runSession({
      prompt: 'Check the source',
      model: (req) =>
        target.run({
          ...req,
          system: [],
          maxTokens: 16000,
          webSearch: caps.webSearch,
          onToolStart: (name) => started.push(name),
        }),
    })
    expect(result.text).toBe('Done')
    expect(requests[0]?.tools).toEqual([
      { type: 'web_search', external_web_access: true, search_content_types: ['text', 'image'] },
    ])
    expect(requests[1]?.input.at(-1)).toEqual(search)
    expect(started).toEqual(['web_search'])
    expect(JSON.stringify(result.history)).not.toContain('web_search_call')
    await target.run({ ...turn, system: [] })
    expect(requests.at(-1)?.tools).toEqual([])
    await new ResponsesSession().run(account, { ...turn, webSearch: 'text' })
    expect(requests.at(-1)?.tools).toEqual([])
  })

  it('caches the developer prefix on Astra and keeps the next tool turn append-only', async () => {
    const bodies: { input: unknown[] }[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return Response.json({
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
        usage: {
          input_tokens: 2090,
          output_tokens: 12,
          input_tokens_details: { cached_tokens: 2000, cache_write_tokens: 90 },
        },
      })
    })
    const req = { ...turn, cacheKey: 'same-scope' }
    const astra = { ...account, model: 'gpt-6.3-astra' }
    const res = await new ResponsesSession().run(astra, req)
    expect(res.usage).toEqual({ inputTokens: 2090, outputTokens: 12, cachedInputTokens: 2000, cacheWriteTokens: 90 })
    await new ResponsesSession().run(astra, {
      ...req,
      messages: [
        ...req.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'inspect', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'current' }] },
      ],
    })
    const [first, second] = bodies
    expect(first).toMatchObject({ prompt_cache_key: 'same-scope', store: false })
    expect(first).not.toHaveProperty('instructions')
    expect(first?.input[0]).toMatchObject({
      role: 'developer',
      content: [{ text: turn.system, prompt_cache_breakpoint: { mode: 'explicit' } }],
    })
    expect(second?.input.slice(0, 2)).toEqual(first?.input)
    expect(second?.input).toHaveLength(4)
    expect(second).toMatchObject({ prompt_cache_key: 'same-scope' })
    await new ResponsesSession().run({ ...account, model: 'gpt-5.5' }, req)
    expect(bodies[2]).toMatchObject({ instructions: turn.system, prompt_cache_key: 'same-scope' })
    expect(JSON.stringify(bodies[2])).not.toContain('prompt_cache_breakpoint')
    expect(req.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('requests a batch on ChatGPT and keeps each screenshot with its call across the next turn', async () => {
    const drafts = ['poster', 'sauce', 'portrait', 'breakfast']
    const calls = drafts.map((id) => ({
      type: 'function_call',
      call_id: `call_${id}`,
      name: 'screenshot_frame',
      arguments: JSON.stringify({ frame_id: id, feed_preview: true }),
    }))
    const send = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          [
            ...calls.map((item) => ({ type: 'response.output_item.done', item })),
            { type: 'response.completed', response: { status: 'completed' } },
          ]
            .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
            .join(''),
        ),
    )
    vi.stubGlobal('fetch', send)
    const result = await new ResponsesSession().run(
      { ...account, kind: 'chatgpt', accessToken: 'token' },
      { ...turn, tools: [{ name: 'screenshot_frame', input_schema: { type: 'object' } }] },
    )
    expect(JSON.parse(String(send.mock.calls[0]![1].body))).toMatchObject({ parallel_tool_calls: true })
    expect(result.content).toMatchObject(
      drafts.map((id) => ({ type: 'tool_use', id: `call_${id}`, input: { frame_id: id, feed_preview: true } })),
    )
    const items = toInput([
      { role: 'assistant', content: result.content },
      {
        role: 'user',
        content: calls.map(({ call_id }) => ({
          type: 'tool_result',
          tool_use_id: call_id,
          content: ['full', 'feed'].map((size) => ({
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: `${call_id}_${size}` },
          })),
        })),
      },
    ]) as Item[]
    const ids = calls.map((call) => call.call_id)
    expect(items.map((item) => item.call_id)).toEqual([...ids, ...ids])
    expect(items.slice(calls.length)).toMatchObject(
      ids.map((id) => ({
        type: 'function_call_output',
        call_id: id,
        output: [
          { type: 'input_image', image_url: `data:image/jpeg;base64,${id}_full` },
          { type: 'input_image', image_url: `data:image/jpeg;base64,${id}_feed` },
        ],
      })),
    )
  })

  it.each(['chatgpt', 'openai-key'] as const)(
    'retains the selected model, effort and provider state across Orbit tool turns on %s',
    async (kind) => {
      const target = await orbitModel(
        {
          ...account,
          kind,
          model: 'gpt-6.2-sol',
          effort: 'low',
          accessToken: 'test',
          refreshToken: 'test',
          expiresAt: Date.now() + 3600000,
        },
        { provider: kind, model: 'gpt-6.3-astra', effort: 'high' },
      )
      if (!target) throw new Error('Orbit unavailable')
      const requests: { input: unknown[] }[] = []
      const outputs = ['first', 'second'].map((id) => [
        { type: 'reasoning', id: 'rs_' + id, encrypted_content: 'opaque-' + id, summary: [] },
        {
          type: 'message',
          role: 'assistant',
          phase: 'commentary',
          content: [{ type: 'output_text', text: 'Checking ' + id }],
        },
        { type: 'function_call', call_id: id, name: 'inspect_frame', arguments: JSON.stringify({ frame_id: id }) },
      ])
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        const output = outputs[requests.length] ?? [
          {
            type: 'message',
            role: 'assistant',
            phase: 'commentary',
            content: [{ type: 'output_text', text: 'Finishing up.' }],
          },
          {
            type: 'message',
            role: 'assistant',
            phase: 'final_answer',
            content: [{ type: 'output_text', text: 'Done.' }],
          },
        ]
        requests.push(JSON.parse(String(init.body)))
        if (kind === 'openai-key') return Response.json({ output })
        return new Response(
          [
            ...output.map((item) => ({ type: 'response.output_item.done', item })),
            { type: 'response.completed', response: { status: 'completed' } },
          ]
            .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
            .join(''),
        )
      })
      let snapshot = ''
      const result = await runSession({
        prompt: 'Check the frames',
        session: {
          prompt: 'Check the frames',
          store: {
            load: async () => undefined,
            save: async (data) => {
              snapshot = data
            },
          },
        },
        tools: [{ name: 'inspect_frame', input_schema: { type: 'object' } }],
        model: (req) => target.run({ ...req, system: [{ text: 'Use Tondo.' }], maxTokens: 16000 }),
        execute: async (call) => ({ content: 'result for ' + call.id }),
      })
      expect(result.text).toBe('Done.')
      expect(requests).toHaveLength(3)
      for (const body of requests)
        expect(body).toMatchObject({
          model: 'gpt-6.3-astra',
          reasoning: { effort: 'high' },
          store: false,
          include: ['reasoning.encrypted_content'],
        })
      expect(requests[2]!.input).toEqual([
        ...requests[0]!.input,
        ...outputs[0]!,
        { type: 'function_call_output', call_id: 'first', output: 'result for first' },
        ...outputs[1]!,
        { type: 'function_call_output', call_id: 'second', output: 'result for second' },
      ])
      await result.commit(result.text)
      expect(snapshot).toContain('Done.')
      expect(snapshot).not.toContain('Checking first')
      expect(JSON.stringify(result.history)).not.toContain('opaque-')
      expect(snapshot).not.toContain('opaque-')
    },
  )

  it('uses the conversation key for ChatGPT session routing and collects streamed cache usage', async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => {
      const response = {
        usage: { input_tokens: 5180, input_tokens_details: { cached_tokens: 5090 }, output_tokens: 32 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      }
      return new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n')
    })
    vi.stubGlobal('fetch', send)
    for (const key of ['session-a', 'session-a', 'session-b']) {
      const res = await new ResponsesSession().run(
        { ...account, kind: 'chatgpt', model: 'gpt-6.3-astra', accessToken: 'token' },
        { ...turn, cacheKey: key },
      )
      expect(res.usage).toEqual({ inputTokens: 5180, cachedInputTokens: 5090, outputTokens: 32 })
      const sent = send.mock.calls.at(-1)![1]
      expect(new Headers(sent.headers).get('session_id')).toBe(key)
      expect(JSON.parse(String(sent.body))).toMatchObject({ prompt_cache_key: key, store: false })
      expect(String(sent.body)).not.toContain('prompt_cache_breakpoint')
    }
  })

  it('thinks as hard as the account asks, and at the server default until it does', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string))
      return done()
    })
    await new ResponsesSession().run(account, turn)
    await new ResponsesSession().run({ ...account, effort: 'xhigh' }, turn)
    expect(bodies[0]?.reasoning).toEqual({ effort: 'medium' })
    expect(bodies[1]?.reasoning).toEqual({ effort: 'xhigh' })
  })
})

describe('ChatGPT redirect parsing', () => {
  it('accepts the whole pasted redirect URL', () => {
    expect(parseAuthCode('http://localhost:1455/auth/callback?code=abc123&state=xyz')).toEqual({
      code: 'abc123',
      state: 'xyz',
    })
  })

  it('accepts a bare code', () => {
    expect(parseAuthCode('  abc123 ')).toEqual({ code: 'abc123' })
  })

  it('reports OpenAI refusing the connection', () => {
    expect(() =>
      parseAuthCode('http://localhost:1455/auth/callback?error=access_denied&error_description=User+said+no'),
    ).toThrow(/User said no/)
  })

  it('rejects a redirect URL with no code', () => {
    expect(() => parseAuthCode('http://localhost:1455/auth/callback')).toThrow(/no \?code=/)
  })
})

describe('Azure OpenAI transport', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('appends the v1 Responses path to a bare resource endpoint', () => {
    expect(azureResponsesUrl('https://my-res.openai.azure.com')).toBe(
      'https://my-res.openai.azure.com/openai/v1/responses',
    )
    expect(azureResponsesUrl('https://my-res.openai.azure.com/')).toBe(
      'https://my-res.openai.azure.com/openai/v1/responses',
    )
  })

  it('uses an endpoint that already names …/responses as given (APIM front doors)', () => {
    expect(azureResponsesUrl('https://gateway.example.com/openai/v1/responses')).toBe(
      'https://gateway.example.com/openai/v1/responses',
    )
  })

  it('keeps Azure deployment aliases free of model-specific options', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }),
    )
    vi.stubGlobal('fetch', fetch)
    await new ResponsesSession().run(
      { endpoint: 'https://my-res.openai.azure.com', deployment: 'alias', apiKey: 'key' },
      { system: 'same', cacheKey: 'group', messages: [{ role: 'user', content: 'hi' }], tools: [], maxTokens: 200 },
    )
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body))
    expect(body.prompt_cache_key).toBe('group')
    expect(body.input[0]).toMatchObject({ role: 'developer', content: [{ text: 'same' }] })
    expect(JSON.stringify(body)).not.toContain('prompt_cache_breakpoint')
  })

  it('authenticates with api-key, runs the deployment, and sends no reasoning block by default', async () => {
    let seen: { url?: string; headers?: Record<string, string>; body?: Record<string, unknown> } = {}
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) }
      return new Response(
        JSON.stringify({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }],
        }),
        { status: 200 },
      )
    })
    const result = await new ResponsesSession().run(
      { endpoint: 'https://my-res.openai.azure.com', deployment: 'my-gpt', apiKey: 'azkey' },
      { system: 'be a designer', tools: [], messages: [{ role: 'user', content: 'hi' }], maxTokens: 4096 },
    )
    expect(result.content).toEqual([{ type: 'text', text: 'done' }])
    expect(seen.url).toBe('https://my-res.openai.azure.com/openai/v1/responses')
    expect(seen.headers?.['api-key']).toBe('azkey')
    expect(seen.headers?.Authorization).toBeUndefined()
    expect(seen.body?.model).toBe('my-gpt')
    expect(seen.body?.max_output_tokens).toBe(4096)
    /* a non-reasoning deployment 400s on a reasoning block — absent unless
       AZURE_OPENAI_REASONING_EFFORT opts in */
    expect(seen.body).not.toHaveProperty('reasoning')
  })

  it('surfaces rejected credentials as an auth error', async () => {
    vi.stubGlobal('fetch', async () => new Response('denied', { status: 401 }))
    await expect(
      new ResponsesSession().run(
        { endpoint: 'https://my-res.openai.azure.com', deployment: 'my-gpt', apiKey: 'stale' },
        { system: '', tools: [], messages: [], maxTokens: 100 },
      ),
    ).rejects.toThrow(/credentials/)
  })
})

describe('Codex-backend SSE stream', () => {
  const sse = (lines: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const l of lines) controller.enqueue(new TextEncoder().encode(l))
          controller.close()
        },
      }),
    )

  it('streams only explicitly public commentary and keeps the final answer separate', async () => {
    const seen: string[] = []
    const item = {
      type: 'message',
      phase: 'commentary',
      id: 'public',
      content: [{ type: 'output_text', text: 'Checking sizes' }],
    }
    const output = [item, { type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: 'Ready' }] }]
    const events = [
      { type: 'response.output_item.added', item: { type: 'message', phase: 'commentary', id: 'public' } },
      { type: 'response.output_text.delta', item_id: 'public', delta: 'Checking' },
      { type: 'response.output_text.delta', item_id: 'other', delta: 'private' },
      { type: 'response.reasoning_text.delta', item_id: 'public', delta: 'private' },
      { type: 'response.output_item.done', item: { id: 'other', type: 'reasoning', encrypted_content: 'private' } },
      { type: 'response.output_text.delta', item_id: 'public', delta: ' sizes' },
      { type: 'response.output_item.done', item },
      { type: 'response.output_text.delta', item_id: 'public', delta: 'late' },
      { type: 'response.output_item.added', item: { type: 'message', phase: 'commentary' } },
      { type: 'response.output_text.delta', delta: 'unidentified' },
      {
        type: 'response.output_item.done',
        item: { type: 'message', phase: 'partial_answer', content: [{ type: 'output_text', text: 'draft' }] },
      },
      { type: 'response.completed', response: { status: 'completed', output } },
    ]
    const body = await _internal.readEventStream(
      sse([events.map((e) => 'data: ' + JSON.stringify(e)).join('\n')]),
      undefined,
      (_, text) => seen.push(text),
    )
    expect(seen).toEqual(['Checking', 'Checking sizes'])
    expect(fromResponse(body).content).toEqual([{ type: 'text', text: 'Ready' }])
  })

  it('routes input deltas by item and releases both completed and abandoned observers', async () => {
    const seen: string[] = []
    const exec = { type: 'custom_tool_call', id: 'one', name: 'exec', call_id: 'c' }
    const events = [
      { type: 'response.output_item.added', output_index: 0, item: exec },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: { type: 'function_call', name: 'set_frame_html', id: 'two' },
      },
      { type: 'response.custom_tool_call_input.delta', output_index: 0, item_id: 'one', delta: 'html' },
      { type: 'response.custom_tool_call_input.delta', output_index: 0, item_id: 'two', delta: 'wrong' },
      { type: 'response.reasoning_text.delta', output_index: 0, item_id: 'one', delta: 'private' },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'two', delta: 'section' },
      { type: 'response.output_item.done', output_index: 0, item: { ...exec, status: 'completed', input: 'text(1)' } },
      { type: 'response.custom_tool_call_input.delta', output_index: 0, delta: 'late' },
      { type: 'response.failed', response: { error: { message: 'interrupted' } } },
    ]
    await expect(
      _internal.readEventStream(
        sse([events.map((e) => 'data: ' + JSON.stringify(e)).join('\n')]),
        undefined,
        undefined,
        undefined,
        () => seen.push('admitted'),
        undefined,
        (name) => ({
          push: (delta) => seen.push(name + ' ' + delta),
          complete: (input) => seen.push(name + ' final ' + input),
          dispose: () => seen.push(name + ' closed'),
        }),
      ),
    ).rejects.toThrow('interrupted')
    expect(seen).toEqual([
      'code_mode html',
      'set_frame_html section',
      'code_mode final text(1)',
      'admitted',
      'code_mode closed',
      'set_frame_html closed',
    ])
  })

  it('reports cumulative exec bytes before dispatching only the completed script', async () => {
    const seen: unknown[] = []
    const item = { type: 'custom_tool_call', name: 'exec', call_id: 'c' }
    const events = [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.custom_tool_call_input.delta', output_index: 0, delta: 'text(' },
      { type: 'response.custom_tool_call_input.delta', output_index: 0, delta: '"ő")' },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { ...item, input: 'text("ő")', status: 'completed' },
      },
      { type: 'response.completed', response: { status: 'completed' } },
    ]
    vi.useFakeTimers()
    try {
      await _internal.readEventStream(
        sse([events.map((e) => 'data: ' + JSON.stringify(e)).join('\n')]),
        (name) => {
          seen.push(name)
          vi.advanceTimersByTime(2000)
        },
        undefined,
        (name, bytes) => {
          seen.push([name, bytes])
          vi.advanceTimersByTime(2000)
        },
        () => seen.push('ready'),
      )
    } finally {
      vi.useRealTimers()
    }
    expect(seen).toEqual(['code_mode', ['code_mode', 5], ['code_mode', 10], 'ready'])
  })

  it('releases the response stream as soon as the terminal event arrives', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"type":"response.completed","response":{"status":"completed"}}\n\n'),
        )
      },
      cancel,
    })
    expect(await _internal.readEventStream(new Response(stream))).toMatchObject({ status: 'completed' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })

  it('announces only the incoming tool name while the document is still being written', async () => {
    const started: string[] = []
    const body = await _internal.readEventStream(
      sse([
        'data: {"type":"response.output_item.added","item":{"type":"reasoning","name":"ignore"}}\n',
        'data: {"type":"response.output_item.added","item":{"type":"function_call","name":"create_frame","arguments":"private"}}\n',
        'data: {"type":"response.completed","response":{"status":"completed"}}\n',
      ]),
      (name) => started.push(name),
    )
    expect(started).toEqual(['create_frame'])
    expect(body.output).toEqual([])
  })

  /* The Codex backend's response.completed carries only bookkeeping — reading
     output off it alone produced an empty turn on every real run. */
  it('accumulates output items when the completed event carries no output', async () => {
    const body = await _internal.readEventStream(
      sse([
        'data: {"type":"response.created","response":{"id":"resp_1"}}\n',
        'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_1"}}\n',
        'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"call_1","name":"set_status","arguments":"{\\"status\\":\\"Working\\"}"}}\n',
        'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed"}}\n',
        'data: [DONE]\n',
      ]),
    )
    const result = fromResponse(body)
    expect(result.stop_reason).toBe('tool_use')
    expect(result.content).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'set_status', input: { status: 'Working' } },
    ])
  })

  it('prefers the completed event own output when it has one (api.openai.com)', async () => {
    const body = await _internal.readEventStream(
      sse([
        'data: {"type":"response.output_item.done","item":{"type":"message","content":[{"type":"output_text","text":"streamed"}]}}\n',
        'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"authoritative"}]}]}}\n',
      ]),
    )
    expect(fromResponse(body).content).toEqual([{ type: 'text', text: 'authoritative' }])
  })

  it('surfaces a failed stream instead of reporting an empty turn', async () => {
    await expect(
      _internal.readEventStream(
        sse(['data: {"type":"response.failed","response":{"error":{"message":"model overloaded"}}}\n']),
      ),
    ).rejects.toThrow(/model overloaded/)
  })

  it('honors an incomplete event even without the nested status, and rejects corrupt streams', async () => {
    const body = await _internal.readEventStream(
      sse([
        'data: {"type":"response.output_item.done","item":{"type":"function_call","name":"create_frame","call_id":"c","arguments":"{}"}}\n',
        'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}\n',
      ]),
    )
    expect(fromResponse(body)).toMatchObject({ stop_reason: 'max_tokens', content: [] })
    await expect(
      _internal.readEventStream(sse(['data: {"type":\n', 'data: {"type":"response.completed","response":{}}\n'])),
    ).rejects.toThrow('Invalid event')
  })

  it('handles events split across chunk boundaries', async () => {
    const body = await _internal.readEventStream(
      sse([
        'data: {"type":"response.output_item.done","item":{"type":"mess',
        'age","content":[{"type":"output_text","text":"split"}]}}\n',
        'data: {"type":"response.completed","response":{"status":"completed"}}\n',
      ]),
    )
    expect(fromResponse(body).content).toEqual([{ type: 'text', text: 'split' }])
  })
})

describe('Codex Responses protocol', () => {
  afterEach(() => vi.unstubAllGlobals())
  const account = {
    kind: 'chatgpt' as const,
    userId: 'u',
    enabled: true,
    connectedAt: 0,
    accessToken: 'test',
    model: 'gpt-6.3-astra',
  }
  const event = (item: unknown) => 'data: ' + JSON.stringify({ type: 'response.output_item.done', item }) + '\n\n'
  const completed = 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n'

  it.each(['disconnect', 'complete'])(
    'dispatches completed exec before the stream ends and drains exactly once on %s',
    async (end) => {
      const session = new ResponsesSession()
      const requests: { input: Item[]; tools: Item[] }[] = []
      const reasoning = { type: 'reasoning', encrypted_content: 'opaque' }
      const item = {
        type: 'custom_tool_call',
        call_id: 'abc',
        name: 'exec',
        status: 'completed',
        input: 'notify("started");text(await tools.save({}))',
      }
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const order: string[] = []
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)))
        if (requests.length > 1)
          return new Response(event({ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }) + completed)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              controller = c
              c.enqueue(new TextEncoder().encode(event(reasoning) + event(item)))
            },
          }),
        )
      })
      const execute = vi.fn(async () => {
        order.push('save')
        if (end === 'complete') controller.enqueue(new TextEncoder().encode(completed))
        controller.close()
        return 'persisted'
      })
      const result = await runSession({
        prompt: 'go',
        maxTurns: 3,
        codeMode: { runtime: 'codex', tools: [{ name: 'save', input_schema: { type: 'object' } }], execute },
        beforeTools: async () => {
          order.push('admitted')
        },
        model: (req) => session.run(account, { ...req, rawCode: true, system: '', maxTokens: 2000 }),
      })
      expect(result.text).toBe('Done')
      expect(order).toEqual(['admitted', 'save'])
      expect(execute).toHaveBeenCalledOnce()
      expect(requests[0]?.tools).toMatchObject([
        { type: 'custom', name: 'exec', format: { syntax: 'lark' } },
        { name: 'wait' },
      ])
      expect(requests[1]?.input.slice(-4)).toEqual([
        reasoning,
        item,
        {
          type: 'custom_tool_call_output',
          call_id: 'abc',
          output: expect.stringMatching(/^Script completed\nWall time .+ seconds\nOutput:\npersisted$/),
        },
        { type: 'custom_tool_call_output', call_id: 'abc', output: 'started' },
      ])
      expect(JSON.stringify(result.history)).not.toContain('opaque')
    },
  )

  it('uses the Responses compaction trigger, accepts one encrypted item and replays it at its boundary', async () => {
    const session = new ResponsesSession()
    const req = { system: 'sys', messages: [{ role: 'user' as const, content: 'go' }], tools: [], maxTokens: 1000 }
    const item = { type: 'compaction', encrypted_content: 'checkpoint' }
    const requests: { input: unknown[] }[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return new Response(
        (requests.length === 2
          ? event({ type: 'message', content: [{ type: 'output_text', text: 'ok' }] })
          : event(item).repeat(requests.length)) + completed,
      )
    })
    const data = await session.compact(account, req)
    expect(requests[0]?.input.at(-1)).toEqual({ type: 'compaction_trigger' })
    await session.run(account, {
      ...req,
      context: { data, after: 1 },
      messages: [...req.messages, { role: 'user', content: 'next' }],
    })
    expect(requests[1]?.input[1]).toEqual(item)
    await expect(session.compact(account, req)).rejects.toThrow('one completed')
  })
})
