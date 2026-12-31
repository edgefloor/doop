import { turnUsage, type ProviderUsage } from '../packages/model/usage.ts'
import { env } from './env.ts'
import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import type { ModelAccount } from './modelAccounts.ts'

import {
  ModelStreamInterruptedError,
  ModelUnavailableError,
  imagePart,
  isModelUnavailable,
  responseError,
  parseToolCall,
  type Part,
  type TurnBlock,
  type TurnRequest,
  type ToolInputObserver,
  type TurnResult,
  type StopReason,
} from '../packages/model/provider.ts'
export * from '../packages/model/provider.ts'

/**
 * Runs one Orbit turn on OpenAI, speaking the Anthropic message shape
 * the agent loop is already written in. Everything OpenAI-specific — the
 * Responses API item format, tool-call ids, streaming — is contained here, so
 * server/resident.ts stays a single provider-neutral loop.
 *
 * Three transports, one body:
 *  - a connected ChatGPT subscription, through the same Codex backend the
 *    Codex CLI uses (SSE only, no max_output_tokens);
 *  - a plain OpenAI API key against api.openai.com (ordinary JSON);
 *  - an Azure OpenAI deployment (same Responses API, authenticated with
 *    Azure's api-key header) — SERVER config only, the free tier when
 *    TONDO_AGENT_PROVIDER=azure. Deliberately not a connectable per-user
 *    account: a user-supplied endpoint would be a server-side fetch target,
 *    i.e. an SSRF into whatever network Tondo runs on.
 *
 * Provider output items live in memory. Private restart checkpoints can
 * also carry an encrypted compaction item. Published chat excludes both.
 */

export const CHATGPT_URL = env.CHATGPT_RESPONSES_URL
export const OPENAI_URL = env.OPENAI_RESPONSES_URL
// The live catalog filters recommendations to the models available on the account.
export const AGENT_MODELS = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', blurb: 'Flagship reasoning model' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', blurb: 'Previous Astra generation' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', blurb: 'The everyday workhorse. A good default for design work' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', blurb: 'Fast and efficient, at half the price of Sol' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', blurb: 'Fastest and cheapest — fine for small, mechanical edits' },
] as const

export const DEFAULT_OPENAI_MODEL = env.TONDO_AGENT_OPENAI_MODEL
const REASONING_EFFORT = env.TONDO_AGENT_OPENAI_EFFORT
/* Azure deployments are named by their owner and can host non-reasoning
   models, which reject a `reasoning` block outright — so unlike the OpenAI
   paths there is no default effort: unset means the parameter stays home. */
const AZURE_REASONING_EFFORT = env.AZURE_OPENAI_REASONING_EFFORT
/* Azure's v1 surface needs no api-version; older resources can pin one. */
const AZURE_API_VERSION = env.AZURE_OPENAI_API_VERSION

export function isKnownModel(id: string): boolean {
  return AGENT_MODELS.some((model) => model.id === id)
}

/** What this account runs on: the user's choice, else the server default. */
export function modelFor(account: Pick<ModelAccount, 'model'>): string {
  return account.model || DEFAULT_OPENAI_MODEL
}

/** How hard it thinks per turn: the user's choice, else the server default. */
export function effortFor(account: Pick<ModelAccount, 'effort'>): string {
  return account.effort || REASONING_EFFORT
}
/* The Codex backend only answers clients it recognises, so this is the value
   it expects rather than a free-form product name. Override if OpenAI ever
   admits other originators. */
export const ORIGINATOR = env.CHATGPT_ORIGINATOR

type Output = NonNullable<ResponseBody['output']>
type Replay = WeakMap<Anthropic.ContentBlockParam[], Output>

// Preserve interleaved captions, source photos and screenshots on their call.
function toolOutput(block: Anthropic.ToolResultBlockParam): string | Part[] {
  const error = block.is_error ? 'Error: ' : ''
  if (typeof block.content === 'string') return error + (block.content || 'ok')
  const parts: Part[] = []
  for (const part of block.content ?? []) {
    if (part.type === 'text') parts.push({ type: 'input_text', text: part.text })
    if (part.type === 'image') {
      const image = imagePart(part.source)
      if (image) parts.push(image)
    }
  }
  if (parts.every((part) => part.type === 'input_text'))
    return error + (parts.map((part) => part.text).join('\n') || 'ok')
  if (error) parts.unshift({ type: 'input_text', text: error })
  return parts
}

function toInput(messages: Anthropic.MessageParam[], replay?: Replay, rawCode = false): unknown[] {
  const custom = new Set<string>()
  const items: unknown[] = []
  for (const message of messages) {
    if (typeof message.content === 'string') {
      items.push({
        type: 'message',
        role: message.role,
        content: [
          message.role === 'assistant'
            ? { type: 'output_text', text: message.content }
            : { type: 'input_text', text: message.content },
        ],
      })
      continue
    }
    const original = message.role === 'assistant' && replay?.get(message.content)
    if (original) {
      for (const item of original) if (item.type === 'custom_tool_call' && item.call_id) custom.add(item.call_id)
      items.push(...original)
      continue
    }
    const userParts: Part[] = []
    for (const block of message.content) {
      switch (block.type) {
        case 'text':
          if (message.role === 'assistant') {
            items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: block.text }] })
          } else {
            userParts.push({ type: 'input_text', text: block.text })
          }
          break
        case 'tool_use':
          if (rawCode && block.name === 'code_mode') {
            custom.add(block.id)
            items.push({
              type: 'custom_tool_call',
              call_id: block.id,
              name: 'exec',
              input: (block.input as { code: string }).code,
            })
            break
          }
          items.push({
            type: 'function_call',
            call_id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          })
          break
        case 'tool_result':
          items.push({
            type: custom.has(block.tool_use_id) ? 'custom_tool_call_output' : 'function_call_output',
            call_id: block.tool_use_id,
            output: toolOutput(block),
          })
          break
        case 'image': {
          const image = imagePart(block.source)
          if (image) userParts.push(image)
          break
        }
        default:
          break
      }
    }
    if (userParts.length > 0) items.push({ type: 'message', role: 'user', content: userParts })
  }
  return items
}

// Codex 0.180.0 core/src/tools/code_mode/execute_spec.rs
const execGrammar = String.raw`start: pragma_source | plain_source
pragma_source: PRAGMA_LINE NEWLINE SOURCE
plain_source: SOURCE
PRAGMA_LINE: /[ \t]*\/\/ @exec:[^\r\n]*/
NEWLINE: /\r?\n/
SOURCE: /[\s\S]+/`

function toTools(tools: Anthropic.Tool[], rawCode = false): unknown[] {
  return tools.map((tool) =>
    rawCode && tool.name === 'code_mode'
      ? {
          type: 'custom',
          name: 'exec',
          description: tool.description,
          format: { type: 'grammar', syntax: 'lark', definition: execGrammar },
        }
      : {
          type: 'function',
          name: tool.name,
          description: tool.description ?? '',
          parameters: tool.input_schema,
          strict: false,
        },
  )
}

/* ---------------------------------------------------------------- */
/* Responses output -> Anthropic blocks                             */
/* ---------------------------------------------------------------- */

interface ResponseBody {
  usage?: ProviderUsage
  status?: string
  incomplete_details?: { reason?: string }
  error?: { message?: string } | null
  output?: {
    type: string
    phase?: 'commentary' | 'partial_answer' | 'final_answer'
    encrypted_content?: string
    call_id?: string
    id?: string
    name?: string
    arguments?: string
    input?: string
    content?: { type: string; text?: string; refusal?: string }[]
    /** image_generation_call items: the finished image, base64 */
    result?: string | null
    status?: string
  }[]
}

function fromResponse(body: ResponseBody, replay?: Replay): TurnResult {
  const truncated = body.status === 'incomplete' && body.incomplete_details?.reason === 'max_output_tokens'
  if (body.status && body.status !== 'completed' && !truncated)
    throw new Error(`OpenAI response did not complete (${body.incomplete_details?.reason ?? body.status})`)
  const output = body.output ?? []
  const hasFinal = output.some((item) => item.type === 'message' && item.phase === 'final_answer')
  const retained: Output = []
  const content: TurnBlock[] = []
  let refused = false
  let toolCalls = 0
  let interim = false
  let searched = false
  for (const item of output) {
    if (item.type === 'reasoning' && item.encrypted_content) retained.push(item)
    // Provider-executed searches stay on the original turn. They have no
    // local tool_call_id and must never be dispatched by the Orbit loop.
    if (item.type === 'web_search_call') {
      retained.push(item)
      searched = true
    }
    if (item.type === 'message') {
      retained.push(item)
      if (item.phase === 'commentary' || item.phase === 'partial_answer') {
        if (hasFinal) continue
        interim = true
      }
      for (const part of item.content ?? []) {
        if (part.type === 'output_text' && part.text) content.push({ type: 'text', text: part.text })
        else if (part.type === 'refusal') refused = true
      }
    } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      // A complete sibling may survive a token limit. Never dispatch a partial
      // write, even if its truncated argument string happens to parse.
      if (truncated && item.status !== 'completed') continue
      if (item.status && item.status !== 'completed') throw new Error('Incomplete OpenAI tool call')
      toolCalls++
      retained.push(item)
      if (item.type === 'custom_tool_call') {
        if (item.name !== 'exec' || typeof item.input !== 'string' || !item.call_id)
          throw new Error('Invalid custom tool call')
        content.push({ type: 'tool_use', name: 'code_mode', id: item.call_id, input: { code: item.input } })
      } else content.push(parseToolCall(item.call_id, item.name, item.arguments))
    }
  }
  if (searched && !content.length && !hasFinal) interim = true
  const stop: StopReason = refused
    ? 'refusal'
    : toolCalls
      ? 'tool_use'
      : truncated
        ? 'max_tokens'
        : interim
          ? 'continue'
          : 'end_turn'
  /* a response with nothing in it would end the loop silently; make it a
     visible failure instead */
  if (content.length === 0 && !refused && !truncated && !interim) throw new Error('OpenAI returned an empty response')
  if (retained.length) replay?.set(content, retained)
  const usage = turnUsage(body.usage, 'responses')
  return { content, stop_reason: stop, ...(usage && { usage }) }
}

/* ---------------------------------------------------------------- */
/* transports                                                       */
/* ---------------------------------------------------------------- */

/**
 * Pull the final response out of a Responses SSE stream.
 *
 * The output items are accumulated from `response.output_item.done` rather
 * than read off the terminal event: ChatGPT's Codex backend sends a
 * `response.completed` that carries only bookkeeping (id, usage, end_turn)
 * and no output array, so trusting that event alone yields an empty turn.
 * api.openai.com does include the array, and it wins when present.
 */
type ResponseItem = NonNullable<ResponseBody['output']>[number]

function publicText(item: ResponseItem) {
  if (item.type !== 'message' || item.phase !== 'commentary') return
  return item.content
    ?.filter((p) => p.type === 'output_text')
    .map((p) => p.text)
    .join('')
}

// Allow long reasoning turns. A connection with only keepalives must still
// leave time to regenerate the interrupted turn within the run deadline.
const STREAM_IDLE_MS = 180_000

export async function readEventStream(
  res: Response,
  onToolStart?: (name: string) => void,
  onCommentary?: TurnRequest['onCommentary'],
  onToolProgress?: TurnRequest['onToolProgress'],
  onItem?: (items: Output) => void,
  onFirstItem?: () => void,
  observeToolInput?: TurnRequest['observeToolInput'],
): Promise<ResponseBody> {
  if (!res.body) throw new ModelStreamInterruptedError('OpenAI returned no response body')
  const reader = res.body.getReader()
  let idle = false
  const watchdog = setTimeout(() => {
    idle = true
    void reader.cancel().catch(() => {})
  }, STREAM_IDLE_MS)
  const drafts = new Map<
    number,
    {
      name: string
      id?: string
      bytes: number
      reportedAt: number
      observer?: ToolInputObserver
    }
  >()
  const decoder = new TextDecoder()
  let buffer = ''
  const streamed: NonNullable<ResponseBody['output']> = []
  let final: ResponseBody | undefined
  let failure: string | undefined
  const commentary = new Map<string, string>()
  const active = new Set<string>()
  const show = (id: string, text: string) => {
    const bounded = text.slice(0, 2000)
    if (commentary.get(id) === bounded) return
    commentary.set(id, bounded)
    if (bounded) onCommentary?.(id, bounded)
  }
  // The terminal event completes this turn. A proxy can keep the HTTP
  // stream alive afterwards. Don't spend the run deadline waiting for EOF.
  try {
    events: for (;;) {
      const { done, value } = await reader.read().catch((cause: unknown) => {
        if (cause instanceof Error && cause.name === 'AbortError') throw cause
        throw new ModelStreamInterruptedError('Model response stream disconnected', { cause })
      })
      if (idle) throw new ModelStreamInterruptedError('Model response stream stopped sending events')
      if (done && !buffer) break
      buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true })
      let cut = buffer.indexOf('\n')
      for (; cut >= 0; cut = buffer.indexOf('\n')) {
        const line = buffer.slice(0, cut).trim()
        buffer = buffer.slice(cut + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        let event: {
          type?: string
          response?: ResponseBody
          item?: ResponseItem
          item_id?: string
          output_index?: number
          delta?: string
          error?: { message?: string }
          message?: string
        }
        try {
          event = JSON.parse(payload)
        } catch {
          throw new ModelStreamInterruptedError('Invalid event in OpenAI response stream')
        }
        if (event.type?.startsWith('response.') && event.type !== 'response.in_progress') watchdog.refresh()
        if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
          onFirstItem?.()
          onFirstItem = undefined
        }
        const name =
          event.item?.type === 'custom_tool_call' && event.item.name === 'exec'
            ? 'code_mode'
            : event.item?.type === 'function_call'
              ? event.item.name
              : undefined
        if ((onToolProgress || observeToolInput) && event.output_index !== undefined) {
          const index = event.output_index
          if (event.type === 'response.output_item.added') {
            drafts.get(index)?.observer?.dispose()
            drafts.delete(index)
            if (name)
              drafts.set(index, {
                name,
                id: event.item?.id,
                bytes: 0,
                reportedAt: Date.now(),
                observer: observeToolInput?.(name),
              })
          }
          if (
            (event.type === 'response.function_call_arguments.delta' ||
              event.type === 'response.custom_tool_call_input.delta') &&
            typeof event.delta === 'string'
          ) {
            const draft = drafts.get(index)
            if (draft && (!event.item_id || !draft.id || event.item_id === draft.id)) {
              draft.observer?.push(event.delta)
              draft.bytes += Buffer.byteLength(event.delta)
              if (Date.now() - draft.reportedAt >= 2000) {
                draft.reportedAt = Date.now()
                onToolProgress?.(draft.name, draft.bytes)
              }
            }
          }
        }
        if (onCommentary) {
          // A delta carries no phase. Only match an open, explicitly announced
          // message. In particular, never infer its identity from arrival order.
          const id = event.item?.id ?? event.item_id
          if (event.type === 'response.output_item.added' && id) {
            active.delete(id)
            if (event.item?.type === 'message' && event.item.phase === 'commentary') {
              active.add(id)
              show(id, publicText(event.item) ?? '')
            }
          }
          if (event.type === 'response.output_text.delta' && id && active.has(id) && typeof event.delta === 'string')
            show(id, commentary.get(id)! + event.delta)
          if (event.type === 'response.output_item.done' && event.item) {
            if (id) active.delete(id)
            const text = publicText(event.item)
            if (text) show(id ?? '#' + (event.output_index ?? streamed.length), text)
          }
        }
        if (event.type === 'response.output_item.added' && event.item?.type === 'web_search_call')
          onToolStart?.('web_search')
        else if (event.type === 'response.output_item.added' && name) onToolStart?.(name)
        else if (event.type === 'response.output_item.done' && event.item) {
          const draft = event.output_index === undefined ? undefined : drafts.get(event.output_index)
          const completed =
            draft &&
            name === draft.name &&
            event.item.status === 'completed' &&
            (!draft.id || !event.item.id || draft.id === event.item.id)
          const input = event.item.type === 'custom_tool_call' ? event.item.input : event.item.arguments
          if (completed && typeof input === 'string') draft.observer?.complete?.(input)
          streamed.push(event.item)
          if (
            onItem &&
            name &&
            streamed.every(
              (item) =>
                (item.type !== 'function_call' && item.type !== 'custom_tool_call') || item.status === 'completed',
            )
          )
            onItem(streamed)
          if (event.output_index !== undefined) {
            drafts.delete(event.output_index)
            draft?.observer?.dispose(completed ? event.item.call_id : undefined)
          }
        } else if (event.type === 'response.incomplete') final = { ...event.response, status: 'incomplete' }
        else if (event.type === 'response.completed') final = event.response
        else if (event.type === 'response.failed') failure = event.response?.error?.message || 'the response failed'
        else if (event.type === 'error') failure = event.error?.message || event.message || 'stream error'
        if (final || failure) break events
      }
    }
  } finally {
    for (const draft of drafts.values()) draft.observer?.dispose()
    clearTimeout(watchdog)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (failure) throw isModelUnavailable(failure) ? new ModelUnavailableError(failure) : new Error(failure)
  if (!final) throw new ModelStreamInterruptedError('OpenAI stream ended without a completed response')
  if (onCommentary)
    final.output?.forEach((item, index) => {
      const text = publicText(item)
      if (text) show(item.id ?? '#' + index, text)
    })
  return final.output?.length ? final : { ...final, output: streamed }
}

function developerMessage(text: string, breakpoint = false) {
  return {
    type: 'message',
    role: 'developer',
    content: [{ type: 'input_text', text, ...(breakpoint && { prompt_cache_breakpoint: { mode: 'explicit' } }) }],
  }
}

/** Newer Responses models place top-level instructions after the cacheable
 * input. Put the stable prompt ahead of the transcript. Only send explicit
 * breakpoint fields to supported public API models. Deployment aliases
 * and subscription backends can still use their implicit prefix caching. */
function responsePrompt(req: TurnRequest, transport: 'chatgpt' | 'openai' | 'azure', model: string, replay: Replay) {
  const input = toInput(req.messages, replay, req.rawCode)
  if (req.context) {
    if (transport !== 'chatgpt') throw new Error('Unsupported provider checkpoint')
    input.splice(req.context.after, 0, { type: 'compaction', encrypted_content: req.context.data })
  }
  const key = req.cacheKey ? { prompt_cache_key: req.cacheKey } : {}
  const base = transport === 'chatgpt' && req.modelInstructions
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model)
  const modern = version && (Number(version[1]) >= 6 || (version[1] === '5' && Number(version[2]) >= 6))
  const cacheable = req.cacheKey && req.system && (transport === 'azure' ? !AZURE_API_VERSION : modern)
  if (!base && !cacheable) return { ...key, instructions: req.system, input }
  if (req.system) input.unshift(developerMessage(req.system, transport === 'openai'))
  if (base) input.unshift(developerMessage(base))
  return {
    ...key,
    // Some subscription endpoints require a nonempty instructions field.
    ...(transport === 'chatgpt' && { instructions: 'Follow the developer instructions in the input.' }),
    input,
  }
}

/** Everything one Azure OpenAI call needs, straight from the AZURE_OPENAI_*
 *  env vars — server config, never user input. */
export interface AzureConfig {
  /** the resource base (https://….openai.azure.com) or a full …/responses URL */
  endpoint: string
  deployment: string
  apiKey: string
}

/** The Responses URL for an Azure resource. A bare endpoint gets the v1
 *  path appended; an endpoint that already names …/responses (an APIM
 *  front door, say) is used as given. */
export function azureResponsesUrl(endpoint: string): string {
  const base = endpoint.replace(/\/+$/, '')
  const url = new URL(base).pathname.endsWith('/responses') ? base : `${base}/openai/v1/responses`
  return AZURE_API_VERSION ? `${url}?api-version=${encodeURIComponent(AZURE_API_VERSION)}` : url
}

interface Endpoint {
  transport: 'chatgpt' | 'openai' | 'azure'
  label: string
  url: string
  model: string
  effort?: string
  headers: Record<string, string>
}

function endpointFor(account: ModelAccount | AzureConfig, cacheKey?: string): Endpoint {
  if ('deployment' in account)
    return {
      transport: 'azure',
      label: 'Azure OpenAI',
      url: azureResponsesUrl(account.endpoint),
      model: account.deployment,
      effort: AZURE_REASONING_EFFORT,
      headers: { 'api-key': account.apiKey },
    }
  if (account.kind === 'openai-key')
    return {
      transport: 'openai',
      label: 'OpenAI',
      url: OPENAI_URL,
      model: modelFor(account),
      effort: effortFor(account),
      headers: { Authorization: `Bearer ${account.apiKey}` },
    }
  if (account.kind !== 'chatgpt') throw new Error(`${account.kind} accounts do not use the OpenAI transport`)
  return {
    transport: 'chatgpt',
    label: 'ChatGPT',
    url: CHATGPT_URL,
    model: modelFor(account),
    effort: effortFor(account),
    headers: {
      Authorization: `Bearer ${account.accessToken}`,
      Accept: 'text/event-stream',
      'OpenAI-Beta': 'responses=experimental',
      originator: ORIGINATOR,
      session_id: cacheKey ?? randomUUID(),
      ...(account.accountId ? { 'chatgpt-account-id': account.accountId } : {}),
    },
  }
}

/** One instance per Orbit run. Orbit carries the assistant content array forward
 * unchanged. Its identity lets us replay the provider's ordered items, including
 * encrypted state and message phase, without serializing them into chat history. */
export class ResponsesSession {
  private readonly replay: Replay = new WeakMap()

  async run(account: ModelAccount | AzureConfig, req: TurnRequest): Promise<TurnResult> {
    return fromResponse(await this.request(account, req, false), this.replay)
  }

  async compact(account: ModelAccount, req: TurnRequest): Promise<string> {
    const body = await this.request(account, req, true)
    const outputs = body.output?.filter((item) => item.type === 'compaction' || item.type === 'compaction_summary')
    const data = outputs?.[0]?.encrypted_content
    if ((body.status && body.status !== 'completed') || outputs?.length !== 1 || !data)
      throw new Error('Expected one completed provider compaction item')
    return data
  }

  private async request(
    account: ModelAccount | AzureConfig,
    req: TurnRequest,
    compact: boolean,
  ): Promise<ResponseBody> {
    const { transport, label, url, model, effort, headers } = endpointFor(account, req.cacheKey)
    const stream = transport === 'chatgpt' || !!req.onCommentary
    const tools = toTools(req.tools, req.rawCode)
    if (transport === 'chatgpt' && req.webSearch) {
      tools.push({
        type: 'web_search',
        external_web_access: true,
        ...(req.webSearch === 'text_and_image' && { search_content_types: ['text', 'image'] }),
      })
    }
    const prompt = responsePrompt(req, transport, model, this.replay)
    if (compact) {
      if (transport !== 'chatgpt') throw new Error('Unsupported provider compaction')
      prompt.input.push({ type: 'compaction_trigger' })
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        ...prompt,
        tools,
        tool_choice: 'auto',
        parallel_tool_calls: transport !== 'azure',
        ...(effort && { reasoning: { effort }, include: ['reasoning.encrypted_content'] }),
        store: false,
        ...(stream && { stream: true }),
        ...(transport !== 'chatgpt' && { max_output_tokens: req.maxTokens }),
      }),
      signal: req.signal,
    })
    if (!res.ok) throw await responseError(res, label)
    const sse = stream && !res.headers.get('content-type')?.includes('application/json')
    const admit = !compact && req.onToolCall
    const body: ResponseBody = sse
      ? await readEventStream(
          res,
          req.onToolStart,
          req.onCommentary,
          req.onToolProgress,
          admit
            ? (items) => {
                const { content, stop_reason } = fromResponse({ output: items }, this.replay)
                const call = content.at(-1)
                if (stop_reason === 'tool_use' && call?.type === 'tool_use') admit(call, content)
              }
            : undefined,
          req.onFirstItem,
          compact ? undefined : req.observeToolInput,
        )
      : await res.json()
    if (!sse && req.onCommentary)
      body.output?.forEach((item, index) => {
        const text = publicText(item)
        if (text) req.onCommentary?.(item.id ?? String(index), text)
      })
    return body
  }
}

/* exported for tests */
export const _internal = { toInput, toTools, fromResponse, toolOutput, readEventStream }
