import { env } from './env.ts'
import packageJson from '../package.json' with { type: 'json' }
import type { ChatCompletionsConfig } from '../packages/model/chat.ts'
export {
  type ChatCompletionsConfig,
  IMAGE_OMITTED_NOTE,
  runChatCompletionsTurn,
  _internal,
} from '../packages/model/chat.ts'

/**
 * Tondo's account configuration for Orbit's Chat Completions transport.
 *
 *  - OpenRouter (a user's `sk-or-` key) — one key, many vendors' models;
 *  - Google Gemini (a user's AI Studio key), through Google's own
 *    OpenAI-compatibility endpoint;
 *  - DeepSeek and Kimi (Moonshot), whose own APIs speak Chat Completions,
 *    and Kimi Code, a Kimi membership's coding quota;
 *  - Mistral (La Plateforme), whose API is Chat Completions as well.
 *
 * The built-in providers' URLs are fixed constants: a configurable base URL
 * would be a server-side fetch target, i.e. an SSRF into whatever network
 * Tondo runs on. The one exception is a custom provider, whose URL a person
 * typed; its config carries server/customProviderFetch.ts as its `fetch`,
 * which only reaches public addresses unless the operator allows more.
 */

const OPENROUTER_URL = env.OPENROUTER_CHAT_URL
const GEMINI_OPENAI_URL = env.GEMINI_OPENAI_CHAT_URL
const DEEPSEEK_URL = env.DEEPSEEK_CHAT_URL
const KIMI_URL = env.KIMI_CHAT_URL
const KIMI_CODE_URL = env.KIMI_CODE_CHAT_URL
const MISTRAL_URL = env.MISTRAL_CHAT_URL

const APP_ORIGIN = env.BETTER_AUTH_URL

export function openrouterConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: OPENROUTER_URL,
    promptCache: 'openrouter',
    /* the attribution headers are how OpenRouter credits the calling app */
    headers: { Authorization: `Bearer ${apiKey}`, 'HTTP-Referer': APP_ORIGIN, 'X-Title': 'Tondo' },
    model,
    label: 'OpenRouter',
    vision,
  }
}

export function geminiConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: GEMINI_OPENAI_URL,
    headers: { Authorization: `Bearer ${apiKey}` },
    model,
    label: 'Gemini',
    vision,
  }
}

export function deepseekConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: DEEPSEEK_URL,
    headers: { Authorization: `Bearer ${apiKey}` },
    model,
    label: 'DeepSeek',
    vision,
    echoReasoning: true,
  }
}

export function kimiConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: KIMI_URL,
    headers: { Authorization: `Bearer ${apiKey}` },
    model,
    label: 'Kimi',
    vision,
    echoReasoning: true,
  }
}

export function kimiCodeConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: KIMI_CODE_URL,
    /* Kimi Code's terms ask every tool to name itself truthfully; a disguised
       client can cost the member their plan */
    headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': `Tondo/${packageJson.version}` },
    model,
    label: 'Kimi Code',
    vision,
    echoReasoning: true,
  }
}

export function mistralConfig(apiKey: string, model: string, vision: boolean): ChatCompletionsConfig {
  return {
    url: MISTRAL_URL,
    promptCache: 'key',
    headers: { Authorization: `Bearer ${apiKey}` },
    model,
    label: 'Mistral',
    vision,
    nativeContent: true,
  }
}

/** A Le Chat subscription: the OIDC id token is the bearer the chat endpoint
 *  authenticates, and the caller's organization/workspace ride in the
 *  x-external-* headers. Model ids are the plain ones the Mistral Vibe CLI
 *  sends (e.g. mistral-large-4-0). */
export function lechatConfig(
  idToken: string,
  organizationId: string,
  workspaceId: string,
  model: string,
  vision: boolean,
  effort?: string,
): ChatCompletionsConfig {
  return {
    url: MISTRAL_URL,
    headers: {
      Authorization: `Bearer ${idToken}`,
      'x-external-organization-id': organizationId,
      'x-external-workspace-id': workspaceId,
    },
    model,
    label: 'Le Chat',
    vision,
    nativeContent: true,
    ...(effort ? { reasoningEffort: effort } : {}),
  }
}
