import type { StopReason } from './stream.ts'
import type Anthropic from '@anthropic-ai/sdk'
import type { TurnUsage } from './usage.ts'

/* thinking blocks carry a Chat Completions model's `reasoning_content`, which
   DeepSeek and Kimi need sent back on every later turn of a run */
export type TurnBlock = Anthropic.TextBlockParam | Anthropic.ToolUseBlockParam | Anthropic.ThinkingBlockParam
export type { StopReason } from './stream.ts'

// Parsing must fail before dispatch. An empty object can be a valid invocation.
export function parseToolCall(
  id: string | undefined,
  name: string | undefined,
  raw: string | undefined,
): Anthropic.ToolUseBlockParam {
  if (typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !name.trim())
    throw new Error('Missing tool call ID or name')
  let input: unknown
  try {
    input = JSON.parse(raw ?? '')
  } catch {
    throw new Error('Malformed tool arguments')
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Expected tool arguments to be an object')
  return { type: 'tool_use', id, name, input }
}

/** Private, speculative input for one provider item. Never a dispatch signal. */
export interface ToolInputObserver {
  push(delta: string): void
  /** Authoritative replacement for sampled or missing deltas, before admission. */
  complete?(input: string): void
  /** After reporting a completed item, pass its call ID. Abandoned items have no ID. */
  dispose(completedCallId?: string): void
}

export interface TurnRequest {
  /** Run-scoped provider base, kept separate from the application and conversation. */
  modelInstructions?: string
  rawCode?: boolean
  context?: { data: string; after: number }
  webSearch?: 'text' | 'text_and_image'
  /** Stable for a conversation, including retries. Omit for one-shot requests. */
  cacheKey?: string
  /** Only a fully decoded, completed provider item may be admitted. */
  onToolCall?: (call: Anthropic.ToolUseBlockParam, prefix: TurnBlock[]) => void
  /** A streamed tool call has begun. Arguments are still incomplete and private. */
  onFirstItem?: () => void
  onToolStart?: (name: string) => void
  /** Public progress carries only the tool name and accumulated argument size. */
  onToolProgress?: (name: string, bytes: number) => void
  observeToolInput?: (name: string) => ToolInputObserver | undefined
  /** Public commentary only. Each update replaces the same item in this turn. */
  onCommentary?: (id: string, text: string) => void
  system: string
  tools: Anthropic.Tool[]
  messages: Anthropic.MessageParam[]
  maxTokens: number
  signal?: AbortSignal
}

export interface TurnResult {
  usage?: TurnUsage
  content: TurnBlock[]
  stop_reason: StopReason
}

/** The connection is no longer usable (revoked, expired past refresh, or the
 *  key was rotated) — the user has to reconnect. */
export class ModelAuthError extends Error {}

/** A connection the person has to fix in Settings, its message saying how:
 *  the card shows that message as it is. */
export class ModelConfigurationError extends ModelAuthError {}

/** The account is fine but cannot run the chosen model — Astra not on a
 *  ChatGPT plan, an API key without access to it — so the fix is a
 *  different tier in Settings, not a reconnect. */
export class ModelUnavailableError extends Error {}

/* how the OpenAI-shaped surfaces phrase "no such model for you": the API's
   `model_not_found` code, the Codex backend's prose about the model not
   existing / access, OpenRouter's endpoint/data-policy refusals and id
   complaints, and Gemini's api-version wording */
const MODEL_UNAVAILABLE =
  /model_not_found|no endpoints found|not a valid model id|is not found for api version|model[^.]{0,80}(does not exist|not found|not available|unsupported|no access|not (have|allowed))/i

export function isModelUnavailable(detail: string): boolean {
  return MODEL_UNAVAILABLE.test(detail)
}

/* ---------------------------------------------------------------- */
/* Anthropic messages -> Responses input items                      */
/* ---------------------------------------------------------------- */

export type Part = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string; detail: 'auto' }

export const IMAGE_NOTE = 'The image(s) above are the result of the tool call you just made.'

export function imagePart(source: { type: string; media_type?: string; data?: string; url?: string }): Part | null {
  if (source.type === 'url' && source.url) return { type: 'input_image', image_url: source.url, detail: 'auto' }
  if (source.type === 'base64' && source.data) {
    return {
      type: 'input_image',
      image_url: `data:${source.media_type || 'image/png'};base64,${source.data}`,
      detail: 'auto',
    }
  }
  return null
}

/** Chat Completions requires text-only tool messages and separate images. */
export function flattenToolResult(block: Anthropic.ToolResultBlockParam): { text: string; images: Part[] } {
  const images: Part[] = []
  const texts: string[] = []
  if (typeof block.content === 'string') {
    texts.push(block.content)
  } else if (Array.isArray(block.content)) {
    for (const part of block.content) {
      if (part.type === 'text') texts.push(part.text)
      else if (part.type === 'image') {
        const image = imagePart(part.source as never)
        if (image) {
          images.push(image)
          texts.push('[image returned — see the attached image below]')
        }
      }
    }
  }
  const body = texts.join('\n').trim() || 'ok'
  return { text: block.is_error ? `Error: ${body}` : body, images }
}

export async function responseError(res: Response, label: string): Promise<Error> {
  const text = await res.text().catch(() => '')
  const detail = text.slice(0, 400)
  if (res.status === 401 || res.status === 403) {
    return new ModelAuthError(`${label} rejected the credentials (${res.status}) — reconnect the account`)
  }
  if (res.status === 429) {
    return new Error(`${label} rate-limited this account (429). ${detail}`)
  }
  if ((res.status === 400 || res.status === 404) && isModelUnavailable(detail)) {
    return new ModelUnavailableError(
      `${label} cannot run this model on the connected account (${res.status}). ${detail}`,
    )
  }
  return new Error(`${label} request failed (${res.status}). ${detail}`)
}

export { ModelStreamInterruptedError } from './stream.ts'
