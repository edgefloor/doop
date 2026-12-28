import { expect, it, vi } from 'vitest'
import { runCode } from '../packages/orbit/src/code.ts'

it('skips sandbox setup when canceled while loading Code Mode', async () => {
  const controller = new AbortController()
  const toJSON = vi.fn(() => 'saved')
  const run = runCode({ tools: [], execute: vi.fn() }, { code: 'return 1' }, { item: { toJSON } }, controller.signal)
  controller.abort()

  expect(await run).toEqual({ output: { is_error: true, content: 'Execution canceled.' } })
  expect(toJSON).not.toHaveBeenCalled()
})

it('signals the active host call and warns about possible writes without exposing the abort reason', async () => {
  const controller = new AbortController()
  const execute = vi.fn(async (_name: string, _args: unknown, signal: AbortSignal) => {
    controller.abort(new Error('private caller details'))
    signal.throwIfAborted()
  })
  const result = await runCode(
    { tools: [{ name: 'write', input_schema: { type: 'object' } }], execute },
    { code: "store('pending', true); await Promise.all([tools.write({}), tools.write({})])" },
    {},
    controller.signal,
  )

  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0]?.[2].aborted).toBe(true)
  expect(result.store).toBeUndefined()
  expect(result.output.is_error).toBe(true)
  expect(result.output.content).toContain('Host calls may have taken effect')
  expect(result.output.content).not.toContain('private caller details')
})
