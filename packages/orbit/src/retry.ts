import { addAbortListener } from 'node:events'
import { ModelStreamInterruptedError } from '../../model/stream.ts'
export { ModelStreamInterruptedError }

const TRANSIENT_CODES = new Set([
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

const MAX_RETRIES = 2

interface RetryOptions {
  isCanceled: () => boolean
  onRetry: (attempt: number) => void | Promise<void>
  signal?: AbortSignal
}

function isCanceled(options: RetryOptions): boolean {
  return options.signal?.aborted || options.isCanceled()
}

function waitForRetry(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    const listener = signal && addAbortListener(signal, done)
    function done() {
      clearTimeout(timer)
      listener?.[Symbol.dispose]()
      resolve()
    }
  })
}

function isInterruptedModelTurn(error: unknown): boolean {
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

/** Retry only response generation. Callers execute tools after this resolves,
 * so incomplete responses cannot replay mutations or discard rewrite drafts.
 * A run canceled during the backoff gives up with the interrupting error
 * itself; the caller already knows the run is canceled and reports that. */
export async function retryModelTurn<T>(run: () => Promise<T>, options: RetryOptions): Promise<T> {
  if (isCanceled(options)) {
    options.signal?.throwIfAborted()
    throw new DOMException('Execution canceled.', 'AbortError')
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (isCanceled(options) || attempt >= MAX_RETRIES || !isInterruptedModelTurn(error)) throw error
      await options.onRetry(attempt + 1)
      if (isCanceled(options)) throw error
      await waitForRetry(1000 * 2 ** attempt, options.signal)
      if (isCanceled(options)) throw error
    }
  }
}
