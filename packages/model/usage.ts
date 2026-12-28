/** Input includes cache reads and writes. Missing counts mean the provider didn't report them. */
export interface TurnUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
}

interface Details {
  cached_tokens?: number
  cache_write_tokens?: number
}

export interface ProviderUsage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: Details
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: Details
  prompt_cache_hit_tokens?: number
  total_cached_tokens?: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

function count(value: number | null | undefined) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Messages reports fresh input separately. Responses and Chat Completions report total input. */
export function turnUsage(
  raw: ProviderUsage | undefined,
  api: 'messages' | 'responses' | 'chat',
): TurnUsage | undefined {
  if (!raw) return
  const input = count(api === 'chat' ? raw.prompt_tokens : raw.input_tokens)
  const outputTokens = count(api === 'chat' ? raw.completion_tokens : raw.output_tokens)
  if (input === undefined || outputTokens === undefined) return
  const details = api === 'chat' ? raw.prompt_tokens_details : raw.input_tokens_details
  const read = count(
    api === 'messages'
      ? raw.cache_read_input_tokens
      : (details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? raw.total_cached_tokens),
  )
  const write = count(api === 'messages' ? raw.cache_creation_input_tokens : details?.cache_write_tokens)
  return {
    inputTokens: api === 'messages' ? input + (read ?? 0) + (write ?? 0) : input,
    outputTokens,
    ...(read !== undefined && { cachedInputTokens: read }),
    ...(write !== undefined && { cacheWriteTokens: write }),
  }
}
