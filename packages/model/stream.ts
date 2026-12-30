export type StopReason = 'continue' | 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal'

/** A model response was cut off before its terminal event. */
export class ModelStreamInterruptedError extends Error {}

const TRANSIENT_CODES = new Set([
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
])

export function isInterruptedModelTurn(error: unknown): boolean {
  const seen = new Set<unknown>()
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error)
    if (error instanceof ModelStreamInterruptedError) return true
    const detail = error as { code?: string; cause?: unknown }
    if (detail.code && TRANSIENT_CODES.has(detail.code)) return true
    error = detail.cause
  }
  return false
}
