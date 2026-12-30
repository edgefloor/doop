import { createHash } from 'node:crypto'
import { turnUsage, type TurnUsage } from '../packages/model/usage.ts'
import { chatgptCapabilities } from './modelCatalog.ts'
import { orbitAvailable } from './orbitRuntime.ts'
import { env, CHATGPT_RESPONSES_ENDPOINT } from './env.ts'
import { DESCRIBER_ANTHROPIC_MODEL, DESCRIBER_MISTRAL_MODEL, DESCRIBER_MODELS } from '../shared/modelMenu.ts'
import type { RunnerPick } from '../shared/agentRunner.ts'
import Anthropic from '@anthropic-ai/sdk'
import {
  withFreshToken,
  accountModelFor,
  accountVisionFor,
  accountWithPick,
  customModelFor,
  lechatEffortFor,
  lechatMenu,
  lechatModelFor,
} from './modelAccounts.ts'
import type { AccountKind, BuiltinAccountKind, ModelAccount } from './modelAccounts.ts'
import { customProviderFetch } from './customProviderFetch.ts'
import { isCustomProviderKind, type CustomModel, type CustomProviderConfig } from '../shared/customProvider.ts'
import {
  ModelAuthError,
  ModelConfigurationError,
  ModelUnavailableError,
  effortFor,
  ResponsesSession,
} from './openaiAgent.ts'
import type { StopReason, TurnBlock, TurnRequest } from './openaiAgent.ts'
import {
  IMAGE_OMITTED_NOTE,
  deepseekConfig,
  geminiConfig,
  kimiCodeConfig,
  kimiConfig,
  lechatConfig,
  mistralConfig,
  openrouterConfig,
  runChatCompletionsTurn,
  type ChatCompletionsConfig,
} from './chatCompletionsAgent.ts'
/* the server tier's Mistral run is the same Chat Completions transport the
   mistral-key account uses, on the server's own key */

/**
 * Which model runs an Orbit turn, and on whose bill.
 *
 * Two layers, resolved in this order:
 *
 *  - a user's own model account (their ChatGPT subscription or an OpenAI API
 *    key) — the moment one is connected, that user's runs move onto it and
 *    the free-task meter stops applying to them;
 *  - the server tier, which pays for the free tasks every account starts
 *    with. TONDO_AGENT_PROVIDER picks what it runs on: 'anthropic' (the
 *    default, on ANTHROPIC_API_KEY), 'azure' (the AZURE_OPENAI_* vars, GPT on
 *    Azure) or 'mistral' (MISTRAL_API_KEY on La Plateforme).
 *
 * A run bills exactly ONE person: the requester behind the work it claims. The
 * queue is worked one requester at a time rather than sweeping several people's
 * cards into a single call, so nobody's subscription ever pays for someone
 * else's request.
 */

export type ServerProvider = 'anthropic' | 'azure' | 'mistral'
type Provider = ServerProvider | AccountKind

export interface AgentTurnRequest extends Omit<TurnRequest, 'system'> {
  /** ordered system blocks; `cache` marks an Anthropic cache breakpoint */
  system: { text: string; cache?: boolean }[]
}

export interface AgentTurnResult {
  usage?: TurnUsage
  content: TurnBlock[]
  stop_reason: StopReason
}

export interface AgentModel {
  /** Bind private checkpoints to the configured endpoint without storing its URL. */
  endpointId?: string
  provider: Provider
  /** for logs and the canvas status line, e.g. "ChatGPT (gpt-5)" */
  label: string
  /** the user whose account pays, when it isn't the server's key */
  userId?: string
  /** false = the model cannot see images and the run degrades to no visual
   *  review; absent means true (every pre-roster provider has vision) */
  vision?: boolean
  compact?(req: AgentTurnRequest): Promise<string>
  capabilities?(signal: AbortSignal): ReturnType<typeof chatgptCapabilities>
  run(req: AgentTurnRequest): Promise<AgentTurnResult>
}

export { ModelAuthError, ModelConfigurationError, ModelUnavailableError }

/* ---------------------------------------------------------------- */
/* the server tier: pays for everyone's free tasks                  */
/* ---------------------------------------------------------------- */

const ANTHROPIC_MODEL = env.TONDO_AGENT_MODEL

let anthropic: Anthropic | null = null

function anthropicTier(model: string = ANTHROPIC_MODEL): AgentModel | null {
  if (!env.ANTHROPIC_API_KEY) {
    warnOnce(
      '[orbit] ANTHROPIC_API_KEY not set — the free Orbit tier is off. Users who connect a model account of their own still get the agent; everyone else sees queued cards and @mentions go unpicked. See README → "Orbit".',
    )
    return null
  }
  if (!anthropic) anthropic = new Anthropic()
  const client = anthropic
  return {
    provider: 'anthropic',
    label: `Orbit (${model})`,
    run: (req) => runAnthropicTurn(client, model, req),
  }
}

/**
 * One Anthropic turn, streamed and collected into a message.
 *
 * Streaming is not for show here: it is what lets a turn run long. The SDK
 * refuses a non-streaming request whose max_tokens implies more than ten
 * minutes of generation ("Streaming is required for operations that may take
 * longer than 10 minutes"), and GitHub recon asks for 32k tokens per turn. A
 * bigger client timeout would silence that check but leave a silent HTTP
 * connection open for the whole generation, which proxies drop. Over SSE the
 * SDK's timeout only guards the wait for headers; the response itself stays
 * alive on the API's ping events until the message is complete.
 */
export async function runAnthropicTurn(
  client: Anthropic,
  model: string,
  req: AgentTurnRequest,
): Promise<AgentTurnResult> {
  // A moving breakpoint covers the growing tool transcript. It needs one of
  // four slots, in addition to the stable system, skills and code blocks.
  const rolling = req.cacheKey && req.system.filter((block) => block.cache).length < 4
  const stream = client.messages.stream(
    {
      model,
      max_tokens: req.maxTokens,
      ...(rolling && { cache_control: { type: 'ephemeral' as const } }),
      system: req.system.map((block) => ({
        type: 'text' as const,
        text: block.text,
        ...(block.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
      })),
      tools: req.tools,
      messages: req.messages,
    },
    { signal: req.signal },
  )
  if (req.onToolStart)
    stream.on('streamEvent', (event) => {
      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use')
        req.onToolStart?.(event.content_block.name)
    })
  const res = await stream.finalMessage()
  const stop: StopReason =
    res.stop_reason === 'refusal'
      ? 'refusal'
      : res.stop_reason === 'max_tokens'
        ? 'max_tokens'
        : res.stop_reason === 'tool_use'
          ? 'tool_use'
          : 'end_turn'
  const usage = turnUsage(res.usage, 'messages')
  return { content: res.content as TurnBlock[], stop_reason: stop, ...(usage && { usage }) }
}

function azureTier(): AgentModel | null {
  const endpoint = env.AZURE_OPENAI_ENDPOINT
  const deployment = env.AZURE_OPENAI_DEPLOYMENT
  const apiKey = env.AZURE_OPENAI_API_KEY
  if (!endpoint || !deployment || !apiKey) {
    warnOnce(
      '[orbit] TONDO_AGENT_PROVIDER=azure needs AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_DEPLOYMENT and AZURE_OPENAI_API_KEY — the free Orbit tier is off until all three are set.',
    )
    return null
  }
  const config = { endpoint, deployment, apiKey }
  const responses = new ResponsesSession()
  return {
    provider: 'azure',
    endpointId: createHash('sha256').update(endpoint).digest('hex'),
    label: `Orbit (${deployment})`,
    async run(req) {
      try {
        return await responses.run(config, flatTurn(req))
      } catch (err) {
        /* these are the SERVER's credentials — "reconnect your account" would
           send users chasing a connection they don't have */
        if (err instanceof ModelAuthError) {
          throw new Error(
            'Azure OpenAI rejected this server’s credentials — check AZURE_OPENAI_API_KEY and AZURE_OPENAI_DEPLOYMENT',
            { cause: err },
          )
        }
        throw err
      }
    },
  }
}

/**
 * The Mistral free tier: a La Plateforme key on MISTRAL_API_KEY, running
 * TONDO_AGENT_MISTRAL_MODEL over the Chat Completions transport (Mistral's API
 * speaks it natively). The URL stays a server constant — a configurable one
 * would be an SSRF target, same reason the Azure endpoint is fixed-shape.
 */
function mistralTier(model: string = env.TONDO_AGENT_MISTRAL_MODEL): AgentModel | null {
  if (!env.MISTRAL_API_KEY) {
    warnOnce(
      '[orbit] TONDO_AGENT_PROVIDER=mistral needs MISTRAL_API_KEY — the free Orbit tier is off. Users who connect a model account of their own still get the agent. See README → "Orbit".',
    )
    return null
  }
  const apiKey = env.MISTRAL_API_KEY
  return {
    provider: 'mistral',
    label: `Orbit (${model})`,
    vision: true,
    async run(req) {
      try {
        return await runChatCompletionsTurn(mistralConfig(apiKey, model, true), flatTurn(req))
      } catch (err) {
        /* these are the SERVER's credentials — "reconnect your account" would
           send users chasing a connection they don't have */
        if (err instanceof ModelAuthError) {
          throw new Error('Mistral rejected this server’s credentials — check MISTRAL_API_KEY', { cause: err })
        }
        throw err
      }
    },
  }
}

const serverTiers: Record<ServerProvider, () => AgentModel | null> = {
  anthropic: anthropicTier,
  azure: azureTier,
  mistral: mistralTier,
}

/* an unknown TONDO_AGENT_PROVIDER fails at boot (server/env.ts) */
function serverProvider(): ServerProvider {
  return env.TONDO_AGENT_PROVIDER
}

/** What the boot banner reports: which provider the free tier would run on,
 *  and whether it actually can. */
export function serverTierInfo(): { provider: ServerProvider; ready: boolean } {
  const provider = serverProvider()
  return { provider, ready: orbitAvailable() && !env.TONDO_HOSTED && serverTiers[provider]() !== null }
}

const warnedAbout = new Set<string>()
function warnOnce(message: string) {
  if (warnedAbout.has(message)) return
  warnedAbout.add(message)
  console.log(message)
}

/* ---------------------------------------------------------------- */
/* a user's own account                                             */
/* ---------------------------------------------------------------- */

const BYO_LABELS: Record<BuiltinAccountKind, string> = {
  chatgpt: 'ChatGPT',
  'openai-key': 'OpenAI',
  'anthropic-key': 'Claude API',
  'openrouter-key': 'OpenRouter',
  'gemini-key': 'Gemini',
  'deepseek-key': 'DeepSeek',
  'kimi-key': 'Kimi',
  'kimi-code': 'Kimi Code',
  'mistral-key': 'Mistral',
  'mistral-sub': 'Le Chat',
}

/* the account kinds that run on the Chat Completions transport */
const CHAT_COMPLETIONS_CONFIGS: Partial<
  Record<BuiltinAccountKind, (apiKey: string, model: string, vision: boolean) => ChatCompletionsConfig>
> = {
  'openrouter-key': openrouterConfig,
  'gemini-key': geminiConfig,
  'deepseek-key': deepseekConfig,
  'kimi-key': kimiConfig,
  'kimi-code': kimiCodeConfig,
  'mistral-key': mistralConfig,
}

/** Responses and Chat Completions take the same turn with one system string. */
function flatTurn(req: AgentTurnRequest) {
  return { ...req, system: req.system.map((block) => block.text).join('\n\n') }
}

/* ---------------------------------------------------------------- */
/* a custom provider: an endpoint its person named                  */
/* ---------------------------------------------------------------- */

/** Where a custom provider's turns go and with what credentials. */
export interface CustomTarget {
  config: CustomProviderConfig
  apiKey?: string
  headers?: Record<string, string>
}

/** The Messages API version a custom Anthropic-compatible endpoint is spoken
 *  to in, whatever version the SDK has moved on to for Anthropic's own API. */
export const CUSTOM_ANTHROPIC_VERSION = '2023-06-01'

/**
 * One turn on a custom provider's model, over the API type its person
 * picked. Every request goes through customProviderFetch (public addresses
 * only, DNS pinned, no redirects), and the output budget is held to what the
 * model was said to allow.
 */
export function customTurn(target: CustomTarget, model: CustomModel): AgentModel['run'] {
  const { config, apiKey, headers = {} } = target
  const budget = (req: AgentTurnRequest) => Math.min(req.maxTokens, model.maxOutputTokens ?? req.maxTokens)
  if (config.apiType === 'anthropic') {
    const client = new Anthropic({
      apiKey: apiKey || null,
      baseURL: config.baseUrl,
      fetch: customProviderFetch,
      /* What compatible endpoints are built against, and what discoverCustomModels
         sends them: the key as X-Api-Key under API version 2023-06-01. The SDK
         would send it as Authorization: Bearer under its own, newer version. With
         no key the header is omitted explicitly, or the SDK refuses to send
         anything; omitting Authorization also keeps a credential from this
         server's environment away from someone else's endpoint. */
      defaultHeaders: {
        'anthropic-version': CUSTOM_ANTHROPIC_VERSION,
        Authorization: null,
        ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
        ...headers,
        ...(apiKey ? {} : { 'X-Api-Key': null }),
      },
    })
    return async (req) => {
      try {
        return await runAnthropicTurn(client, model.id, {
          ...req,
          // Compatible endpoints may not implement automatic prompt caching.
          cacheKey: undefined,
          messages: model.vision ? req.messages : withoutImages(req.messages),
          maxTokens: budget(req),
        })
      } catch (error) {
        if (error instanceof Anthropic.APIError && (error.status === 401 || error.status === 403)) {
          throw new ModelAuthError(`${config.name} rejected the API key. Update it in Settings.`)
        }
        throw error
      }
    }
  }
  const chat: ChatCompletionsConfig = {
    url: `${config.baseUrl}/chat/completions`,
    headers: { ...headers, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    model: model.id,
    label: config.name,
    vision: model.vision,
    ...(config.echoReasoning ? { echoReasoning: true } : {}),
    ...(config.tokenParam ? { tokenParam: config.tokenParam } : {}),
    fetch: customProviderFetch,
  }
  return (req) => runChatCompletionsTurn(chat, { ...flatTurn(req), maxTokens: budget(req) })
}

/**
 * The conversation with every image, top-level or inside a tool result,
 * swapped for the text note the Chat Completions transport uses: a model said
 * not to see images must not be sent any, whichever tool produced them.
 */
export function withoutImages(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const note = { type: 'text' as const, text: IMAGE_OMITTED_NOTE }
  return messages.map((message) => {
    /* a mid-conversation system message is text only: nothing to swap */
    if (message.role === 'system' || typeof message.content === 'string') return message
    return {
      ...message,
      content: message.content.map((block) => {
        if (block.type === 'image') return note
        if (block.type === 'tool_result' && Array.isArray(block.content)) {
          return { ...block, content: block.content.map((part) => (part.type === 'image' ? note : part)) }
        }
        return block
      }),
    }
  })
}

function customModel(account: ModelAccount): AgentModel {
  const config = account.custom
  const model = customModelFor(account)
  if (!config || !model) throw new ModelConfigurationError('Add a model to this custom provider in Settings.')
  return {
    provider: account.kind,
    endpointId: createHash('sha256')
      .update(JSON.stringify([config.baseUrl, config.apiType]))
      .digest('hex'),
    label: `${config.name} (${model.id})`,
    userId: account.userId,
    vision: model.vision,
    run: customTurn(
      {
        config,
        ...(account.apiKey ? { apiKey: account.apiKey } : {}),
        ...(account.headers ? { headers: account.headers } : {}),
      },
      model,
    ),
  }
}

function byoModel(account: ModelAccount): AgentModel {
  const kind = account.kind
  if (isCustomProviderKind(kind)) return customModel(account)
  if (kind === 'anthropic-key') {
    if (!account.apiKey) throw new ModelAuthError('Reconnect your Claude API key in Settings.')
    const client = new Anthropic({ apiKey: account.apiKey })
    const model = accountModelFor(account)
    return {
      provider: account.kind,
      label: `Claude API (${model})`,
      userId: account.userId,
      async run(req) {
        try {
          return await runAnthropicTurn(client, model, req)
        } catch (error) {
          if (
            error instanceof Anthropic.APIError &&
            (error.status === 400 || error.status === 404) &&
            /anthropic-workspace-id|workspace/i.test(error.message)
          ) {
            throw new ModelConfigurationError(
              'Create an Anthropic API key scoped to one workspace, then use Rotate key in Settings → Claude API key and retry.',
            )
          }
          if (error instanceof Anthropic.APIError && (error.status === 401 || error.status === 403)) {
            throw new ModelAuthError('Anthropic rejected your API key. Reconnect it in Settings.')
          }
          throw error
        }
      },
    }
  }
  if (kind === 'mistral-sub') {
    /* a Le Chat subscription: the refreshed id token is the bearer and the
       tenant headers come from the sign-in */
    const model = accountModelFor(account)
    const option = lechatModelFor(account)
    const effort = lechatEffortFor(account)
    return {
      provider: account.kind,
      label: `Le Chat (${model}${effort ? `, ${effort} effort` : ''})`,
      userId: account.userId,
      vision: option?.vision ?? false,
      async run(req) {
        const live = await withFreshToken(account)
        /* Fail after the resident claims the task, where provider errors can
           be surfaced on its card instead of aborting the queue sweep. */
        if (!option)
          throw new ModelUnavailableError(`Le Chat model ${model} is unavailable. Refresh the model list and retry.`)
        if (!live.accessToken || !live.accountId || !live.plan) {
          throw new ModelAuthError('Reconnect your Le Chat subscription in Settings.')
        }
        return runChatCompletionsTurn(
          lechatConfig(live.accessToken, live.accountId, live.plan, model, option.vision, effort),
          flatTurn(req),
        )
      },
    }
  }
  const chatCompletionsConfig = CHAT_COMPLETIONS_CONFIGS[kind]
  if (chatCompletionsConfig) {
    if (!account.apiKey) throw new ModelAuthError(`Reconnect your ${BYO_LABELS[kind]} key in Settings.`)
    const model = accountModelFor(account)
    const vision = accountVisionFor(account)
    const config = chatCompletionsConfig(account.apiKey, model, vision)
    return {
      provider: account.kind,
      label: `${BYO_LABELS[kind]} (${model})`,
      userId: account.userId,
      vision,
      run: (req) => runChatCompletionsTurn(config, flatTurn(req)),
    }
  }
  const responses = new ResponsesSession()
  return {
    provider: account.kind,
    label: `${BYO_LABELS[kind]} (${accountModelFor(account)}, ${effortFor(account)} effort)`,
    userId: account.userId,
    ...(account.kind === 'chatgpt' && {
      ...(env.CHATGPT_RESPONSES_URL === CHATGPT_RESPONSES_ENDPOINT && {
        compact: async (req: AgentTurnRequest) => responses.compact(await withFreshToken(account), flatTurn(req)),
      }),
      capabilities: async (signal: AbortSignal) =>
        chatgptCapabilities(await withFreshToken(account), accountModelFor(account), signal),
    }),
    async run(req) {
      /* refreshed per turn, not per run: a long design run outlives an
         hour-long access token */
      const live = await withFreshToken(account)
      return responses.run(live, flatTurn(req))
    },
  }
}

export async function orbitModel(account: ModelAccount | null, pick?: RunnerPick): Promise<AgentModel | null> {
  if (!orbitAvailable()) return null
  if (account) {
    if (account.kind === 'mistral-sub') await lechatMenu(account)
    return byoModel(accountWithPick(account, pick))
  }
  return env.TONDO_HOSTED ? null : serverTiers[serverProvider()]()
}

/* ---------------------------------------------------------------- */
/* image descriptions: a small tier, never the design model          */
/* ---------------------------------------------------------------- */

/**
 * The model that describes an uploaded image on a user's own account
 * (shared/imageDescriptions.ts): the provider's small vision tier from
 * DESCRIBER_MODELS, or the account's own model at low reasoning effort where
 * the provider's roster is per subscription. Null when the account's model
 * cannot see images — the caller falls through to the server tier.
 */
export function accountDescriber(account: ModelAccount): AgentModel | null {
  const small: ModelAccount = {
    ...account,
    model: DESCRIBER_MODELS[account.kind] ?? account.model,
    effort: 'low',
  }
  if (!accountVisionFor(small)) return null
  return byoModel(small)
}

/** The server tier's describer: Haiku on the Anthropic key, the one
 *  deployment on Azure, Mistral Small on a La Plateforme key. Null when the
 *  free tier is off. */
export function serverDescriber(provider: ServerProvider = serverProvider()): AgentModel | null {
  if (provider === 'anthropic') return anthropicTier(DESCRIBER_ANTHROPIC_MODEL)
  if (provider === 'mistral') return mistralTier(DESCRIBER_MISTRAL_MODEL)
  return azureTier()
}
