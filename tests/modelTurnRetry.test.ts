import { getEventListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { runAgent } from '../packages/orbit/src/loop.ts'
import { ModelStreamInterruptedError, retryModelTurn } from '../packages/orbit/src/retry.ts'
import { readEventStream } from '../server/openaiAgent.ts'

afterEach(() => vi.useRealTimers())
const socketError = () =>
  new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) })
const options = () => ({ isCanceled: () => false, onRetry: vi.fn() })

it('retries dropped responses without executing their partial tool calls', async () => {
  vi.useFakeTimers()
  const execute = vi.fn()
  const run = vi
    .fn()
    .mockImplementationOnce(() =>
      readEventStream(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"response.output_item.done","item":{"type":"function_call","name":"append_frame_rewrite","arguments":"{}"}}\n\n',
                ),
              )
            },
            pull(controller) {
              controller.error(socketError())
            },
          }),
        ),
      ),
    )
    .mockResolvedValueOnce({ output: [{ type: 'function_call', name: 'append_frame_rewrite', arguments: '{}' }] })
  const opts = options()
  const result = retryModelTurn(run, opts).then(execute)
  await vi.runAllTimersAsync()
  await result
  expect(run).toHaveBeenCalledTimes(2)
  expect(opts.onRetry).toHaveBeenCalledExactlyOnceWith(1)
  expect(execute).toHaveBeenCalledTimes(1)
})

it('preserves the conversation cache key across an interrupted model request', async () => {
  vi.useFakeTimers()
  const keys: string[] = []
  const run = runAgent({
    prompt: 'Continue',
    model: async ({ cacheKey }) => {
      keys.push(cacheKey)
      if (keys.length === 1) throw socketError()
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] }
    },
  })
  await vi.runAllTimersAsync()
  const { history } = await run
  expect(history.cacheKey).toBeTruthy()
  expect(keys).toEqual([history.cacheKey, history.cacheKey])
})

it('stops after two retries', async () => {
  vi.useFakeTimers()
  const error = socketError()
  const run = vi.fn().mockRejectedValue(error)
  const { signal } = new AbortController()
  const result = expect(retryModelTurn(run, { ...options(), signal })).rejects.toBe(error)
  await vi.advanceTimersByTimeAsync(999)
  expect(run).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(run).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1999)
  expect(run).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  await result
  expect(run).toHaveBeenCalledTimes(3)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not retry credential errors or arbitrary tool/application errors', async () => {
  const run = vi.fn().mockRejectedValue(new Error('credentials rejected'))
  await expect(retryModelTurn(run, options())).rejects.toThrow('credentials rejected')
  expect(run).toHaveBeenCalledTimes(1)
})

it('does not start another request after cancellation in onRetry', async () => {
  vi.useFakeTimers()
  let canceled = false
  const error = socketError()
  const run = vi.fn().mockRejectedValue(error)
  const result = expect(
    retryModelTurn(run, {
      isCanceled: () => canceled,
      onRetry: () => {
        canceled = true
      },
    }),
  ).rejects.toBe(error)
  await vi.runAllTimersAsync()
  await result
  expect(run).toHaveBeenCalledTimes(1)
})

it('skips the initial request when the signal is already aborted', async () => {
  const signal = AbortSignal.abort()
  const run = vi.fn()
  await expect(retryModelTurn(run, { ...options(), signal })).rejects.toBe(signal.reason)
  expect(run).not.toHaveBeenCalled()
})

it('cancels the pending backoff timer immediately and keeps the model error', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const error = socketError()
  const run = vi.fn().mockRejectedValue(error)
  const result = expect(retryModelTurn(run, { ...options(), signal: controller.signal })).rejects.toBe(error)
  await vi.advanceTimersByTimeAsync(500)
  expect(vi.getTimerCount()).toBe(1)
  controller.abort()
  await result
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  expect(run).toHaveBeenCalledTimes(1)
})

it('recognizes a stream that closes without a terminal response', async () => {
  await expect(readEventStream(new Response('data: {"type":"response.created"}\n\n'))).rejects.toBeInstanceOf(
    ModelStreamInterruptedError,
  )
})

it('retries an unclassified transport termination only at the stream read boundary', async () => {
  vi.useFakeTimers()
  const interrupted = new TypeError('terminated')
  const run = vi
    .fn()
    .mockImplementationOnce(() =>
      readEventStream(
        new Response(
          new ReadableStream({
            start(c) {
              c.error(interrupted)
            },
          }),
        ),
      ),
    )
    .mockResolvedValueOnce('complete')
  const result = retryModelTurn(run, options())
  await vi.runAllTimersAsync()
  expect(await result).toBe('complete')
  expect(run).toHaveBeenCalledTimes(2)
  const failed = vi.fn(() => readEventStream(new Response('data: {"type":"error","message":"terminated"}\n\n')))
  await expect(retryModelTurn(failed, options())).rejects.toThrow('terminated')
  expect(failed).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('expires silent streams even through keepalives and keeps active drafts private', async () => {
  vi.useFakeTimers()
  let feed!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const response = new Response(
    new ReadableStream({
      start(c) {
        feed = c
      },
      cancel,
    }),
  )
  const progress = vi.fn()
  const result = expect(readEventStream(response, undefined, undefined, progress)).rejects.toBeInstanceOf(
    ModelStreamInterruptedError,
  )
  function send(data: object) {
    feed.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n'))
  }
  send({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', name: 'code_mode' } })
  await vi.advanceTimersByTimeAsync(150000)
  send({ type: 'response.function_call_arguments.delta', output_index: 0, delta: 'secret' })
  await vi.advanceTimersByTimeAsync(150000)
  expect(progress).toHaveBeenCalledExactlyOnceWith('code_mode', 6)
  expect(cancel).not.toHaveBeenCalled()
  feed.enqueue(new TextEncoder().encode(': keepalive\n\n'))
  send({ type: 'response.in_progress' })
  await vi.advanceTimersByTimeAsync(30001)
  await result
  expect(cancel).toHaveBeenCalledOnce()
  expect(response.body?.locked).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
