import { turnUsage, type ProviderUsage } from './usage.ts'
import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import {
  IMAGE_NOTE,
  ModelUnavailableError,
  flattenToolResult,
  imagePart,
  isModelUnavailable,
  responseError,
} from './provider.ts'
import type { StopReason, TurnBlock, TurnRequest, TurnResult } from './provider.ts'

export const IMAGE_OMITTED_NOTE = '[image omitted — the selected model cannot view images]'

export interface ChatCompletionsConfig {
  /** Omit on unknown compatible servers. Some reject every unrecognized field. */
  promptCache?: 'key' | 'openrouter'
  /** Full Chat Completions endpoint supplied by the host. */
  url: string
  headers: Record<string, string>
  model: string
  /** for error messages, e.g. "OpenRouter" */
  label: string
  /** false = strip every image into a text note before sending */
  vision: boolean
  /** true = send earlier turns' reasoning back as `reasoning_content` */
  echoReasoning?: boolean
  /** Mistral replays native content chunks, including signed thinking. */
  nativeContent?: boolean
  /** sent as `reasoning_effort` when set — Mistral's wire values map straight
   *  over from Tondo's effort ids (low/medium/high/xhigh, plus none/max) */
  reasoningEffort?: string
  /** the field the output budget goes in; `max_tokens` when unset */
  tokenParam?: 'max_tokens' | 'max_completion_tokens'
  /** the transport for the request; the global fetch when unset */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

/* ---------------------------------------------------------------- */
/* Anthropic messages -> Chat Completions messages                  */
/* ---------------------------------------------------------------- */

type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

type ChatMessage =
  | { role: 'system' | 'user'; content: string | ChatPart[] }
  | {
      role: 'assistant'
      content: string | CompletionContentPart[] | null
      tool_calls?: ChatToolCall[]
      reasoning_content?: string
    }
  | { role: 'tool'; tool_call_id: string; content: string }

interface ChatToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
  /** provider data the call must carry back, e.g. Gemini's thought signature */
  extra_content?: unknown
}

/** a `tool_use` block as this transport keeps it: the call's `extra_content`
 *  stays with it for the next request. Never reaches the Messages API. */
type ChatToolUseBlock = Anthropic.ToolUseBlockParam & { extra_content?: unknown }
type MistralBlock = TurnBlock & { mistralContent?: CompletionContentPart[] }

function toMessages(
  system: string,
  messages: Anthropic.MessageParam[],
  vision: boolean,
  echoReasoning = false,
  nativeContent = false,
): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }]
  for (const message of messages) {
    if (typeof message.content === 'string') {
      out.push(
        message.role === 'assistant'
          ? { role: 'assistant', content: message.content }
          : { role: 'user', content: message.content },
      )
      continue
    }
    if (message.role === 'assistant') {
      const texts: string[] = []
      const thoughts: string[] = []
      const calls: ChatToolCall[] = []
      for (const block of message.content) {
        if (block.type === 'text') texts.push(block.text)
        else if (block.type === 'thinking') thoughts.push(block.thinking)
        else if (block.type === 'tool_use') {
          const { extra_content } = block as ChatToolUseBlock
          calls.push({
            id: block.id,
            type: 'function',
            function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
            ...(extra_content === undefined ? {} : { extra_content }),
          })
        }
      }
      out.push({
        role: 'assistant',
        content:
          (nativeContent
            ? (message.content.find((block) => (block as MistralBlock).mistralContent) as MistralBlock | undefined)
                ?.mistralContent
            : undefined) ?? (texts.length > 0 ? texts.join('\n') : null),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
        ...(echoReasoning && thoughts.length > 0 ? { reasoning_content: thoughts.join('\n') } : {}),
      })
      continue
    }
    /* a user message: tool results first (they must directly follow the
       assistant's tool_calls), then any remaining text/images, then the
       images the text-only tool messages had to leave behind */
    const userParts: ChatPart[] = []
    const trailingImages: ChatPart[] = []
    for (const block of message.content) {
      switch (block.type) {
        case 'tool_result': {
          const { text, images } = flattenToolResult(block)
          out.push({
            role: 'tool',
            tool_call_id: block.tool_use_id,
            content: vision
              ? text
              : text.replaceAll('[image returned — see the attached image below]', IMAGE_OMITTED_NOTE),
          })
          if (vision) {
            for (const image of images) {
              if (image.type === 'input_image')
                trailingImages.push({ type: 'image_url', image_url: { url: image.image_url } })
            }
          }
          break
        }
        case 'text':
          userParts.push({ type: 'text', text: block.text })
          break
        case 'image': {
          if (!vision) {
            userParts.push({ type: 'text', text: IMAGE_OMITTED_NOTE })
            break
          }
          const image = imagePart(block.source as never)
          if (image && image.type === 'input_image') {
            userParts.push({ type: 'image_url', image_url: { url: image.image_url } })
          }
          break
        }
        default:
          break
      }
    }
    if (userParts.length > 0) out.push({ role: 'user', content: userParts })
    if (trailingImages.length > 0) {
      out.push({ role: 'user', content: [...trailingImages, { type: 'text', text: IMAGE_NOTE }] })
    }
  }
  return out
}

function toTools(tools: Anthropic.Tool[]): unknown[] {
  return tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description ?? '', parameters: tool.input_schema },
  }))
}

/* ---------------------------------------------------------------- */
/* Chat Completions output -> Anthropic blocks                      */
/* ---------------------------------------------------------------- */

interface CompletionContentPart {
  type?: string
  text?: string
  thinking?: string | { type?: string; text?: string; [key: string]: unknown }[]
  [key: string]: unknown
}

interface CompletionBody {
  usage?: ProviderUsage
  /* OpenRouter reports some failures as an error object on a 200 */
  error?: { message?: string } | null
  choices?: {
    finish_reason?: string
    message?: {
      /* a plain string when the model does not reason; an array of parts —
         text and thinking — when it does (Mistral's Large 4 does) */
      content?: string | CompletionContentPart[] | null
      reasoning_content?: string | null
      refusal?: string | null
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[]
    }
  }[]
}

function fromCompletion(body: CompletionBody, label: string, nativeContent = false): TurnResult {
  if (body.error?.message) {
    throw isModelUnavailable(body.error.message)
      ? new ModelUnavailableError(`${label}: ${body.error.message}`)
      : new Error(`${label}: ${body.error.message}`)
  }
  const choice = body.choices?.[0]
  if (!choice?.message) throw new Error(`${label} returned an empty response`)
  const content: TurnBlock[] = []
  /* kept for the next request, never shown: the signature is Anthropic's and
     this block never reaches the Messages API */
  if (choice.message.reasoning_content) {
    content.push({ type: 'thinking', thinking: choice.message.reasoning_content, signature: '' })
  }
  /* content is a string, or an array of parts when the model reasons — an
     array read as a string is what turns a reply into "[object Object]" */
  const raw = choice.message.content
  const parts: CompletionContentPart[] =
    typeof raw === 'string' ? (raw ? [{ type: 'text', text: raw }] : []) : (raw ?? [])
  for (const part of parts) {
    if (part.type === 'thinking' || part.type === 'reasoning') {
      const thought = Array.isArray(part.thinking)
        ? part.thinking
            .filter((chunk) => chunk.type === 'text' && typeof chunk.text === 'string')
            .map((chunk) => chunk.text)
            .join('\n')
        : (part.thinking ?? part.text)
      if (thought) content.push({ type: 'thinking', thinking: thought, signature: '' })
    } else if (part.text) {
      content.push({ type: 'text', text: part.text })
    }
  }
  const refused = Boolean(choice.message.refusal)
  let toolCalls = 0
  for (const call of choice.message.tool_calls ?? []) {
    toolCalls++
    let input: unknown
    try {
      input = call.function?.arguments ? JSON.parse(call.function.arguments) : {}
    } catch {
      /* a malformed argument blob becomes an empty call; the tool's own
         validation then returns a usable error to the model */
      input = {}
    }
    const block: ChatToolUseBlock = {
      type: 'tool_use',
      id: call.id || `call_${randomUUID()}`,
      name: call.function?.name || 'unknown',
      input: input as Record<string, unknown>,
      ...(call.extra_content === undefined ? {} : { extra_content: call.extra_content }),
    }
    content.push(block)
  }
  const truncated = choice.finish_reason === 'length'
  const stop: StopReason = refused ? 'refusal' : toolCalls > 0 ? 'tool_use' : truncated ? 'max_tokens' : 'end_turn'
  /* a response with nothing in it would end the loop silently; make it a
     visible failure instead */
  if (!content.some((block) => block.type !== 'thinking') && !refused)
    throw new Error(`${label} returned an empty response`)
  /* Keep the exact native assistant content, including non-text references
     and opaque thinking signatures, for Mistral's next turn. */
  if (nativeContent && Array.isArray(raw) && content[0]) {
    ;(content[0] as MistralBlock).mistralContent = raw
  }
  const usage = turnUsage(body.usage, 'chat')
  return { content, stop_reason: stop, ...(usage && { usage }) }
}

/* ---------------------------------------------------------------- */
/* transport                                                        */
/* ---------------------------------------------------------------- */

function cacheFields(config: ChatCompletionsConfig, key?: string) {
  if (!key) return {}
  if (config.promptCache === 'key') return { prompt_cache_key: key }
  if (config.promptCache === 'openrouter') {
    return {
      session_id: key,
      ...(config.model.startsWith('anthropic/claude-') && { cache_control: { type: 'ephemeral' } }),
    }
  }
  return {}
}

export async function runChatCompletionsTurn(config: ChatCompletionsConfig, req: TurnRequest): Promise<TurnResult> {
  const send = config.fetch ?? fetch
  const res = await send(config.url, {
    method: 'POST',
    headers: { ...config.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      ...cacheFields(config, req.cacheKey),
      messages: toMessages(req.system, req.messages, config.vision, config.echoReasoning, config.nativeContent),
      ...(req.tools.length && { tools: toTools(req.tools), tool_choice: 'auto' }),
      [config.tokenParam ?? 'max_tokens']: req.maxTokens,
      ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
    }),
    ...(req.signal ? { signal: req.signal } : {}),
  })
  if (!res.ok) throw await responseError(res, config.label)
  return fromCompletion((await res.json()) as CompletionBody, config.label, config.nativeContent)
}

/* exported for tests */
export const _internal = { toMessages, toTools, fromCompletion }
