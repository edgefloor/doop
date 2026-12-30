import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Agent, fetch } from 'undici'
import { env } from './env.ts'
import {
  matchesSecret,
  harnessEventSchema,
  harnessStream,
  HARNESS_TIMEOUT_MS,
  managedHarnessResultSchema,
  httpOrigin,
} from '../shared/managedHarness.ts'
import type { LocalHarnessRequest } from './localAgentRuns.ts'

const workerSchema = z.strictObject({
  url: z.string().transform(httpOrigin),
  token: z.string().min(32),
  provider: z.enum(['gemini-cloud', 'codex-cloud', 'claude-cloud']),
})
export type ManagedHarnessWorker = z.infer<typeof workerSchema>

/** Operator-managed per-user routing. Never accept worker destinations from browser requests. */
export function managedHarnessWorkerFor(userId: string): ManagedHarnessWorker | undefined {
  const raw = env.TONDO_MANAGED_HARNESSES
  const pilot = env.TONDO_GEMINI_CLOUD_WORKERS
  if (!raw && !pilot) return undefined
  try {
    if (raw && pilot) throw new Error()
    const schema = raw
      ? workerSchema
      : workerSchema.extend({ provider: z.literal('gemini-cloud').default('gemini-cloud') })
    const workers = z.record(z.string().min(1), schema).parse(JSON.parse(raw || pilot!))
    const entries = Object.values(workers)
    if (
      Object.hasOwn(workers, '*') ||
      entries.some((w) => {
        const url = new URL(w.url)
        return (
          (raw && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
          env.TONDO_ORBIT_WORKERS.some((other) => w.token === other.token || w.url === other.url)
        )
      }) ||
      new Set(entries.map((worker) => worker.url)).size !== entries.length ||
      new Set(entries.map((worker) => worker.token)).size !== entries.length
    ) {
      throw new Error('Each managed user needs a distinct worker and secret')
    }
    return Object.hasOwn(workers, userId) ? workers[userId] : undefined
  } catch {
    // Parsing errors can contain the supplied value, including worker secrets.
    throw new Error(
      raw ? 'Invalid TONDO_MANAGED_HARNESSES configuration' : 'Invalid TONDO_GEMINI_CLOUD_WORKERS configuration',
    )
  }
}

async function readStream(body: AsyncIterable<Uint8Array>, request: LocalHarnessRequest) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let partial = ''
  let bytes = 0
  let result: z.infer<typeof managedHarnessResultSchema> | undefined
  for await (const chunk of body) {
    bytes += chunk.byteLength
    if (bytes > 2_000_000) throw new Error('Worker stream too large')
    const lines = (partial + decoder.decode(chunk, { stream: true })).split('\n')
    partial = lines.pop()!
    for (const raw of lines) {
      if (!raw) continue
      if (result) throw new Error('Unexpected worker event')
      const event = harnessEventSchema.parse(JSON.parse(raw))
      if (event.type === 'result') result = event.result
      else if (!request.signal?.aborted && !request.isCanceled?.()) request.progress?.(event)
    }
  }
  if (!result || partial + decoder.decode()) throw new Error('Incomplete worker response')
  return result
}

interface Run {
  userId: string
  worker: ManagedHarnessWorker
  token: string
  request: LocalHarnessRequest
  expiresAt: number
  active: boolean
  tail: Promise<unknown>
}

class ManagedHarnessRuns {
  private runs = new Map<string, Run>()

  authorized(id: string, token: string): Run | undefined {
    const run = this.runs.get(id)
    if (!run?.active || run.expiresAt <= Date.now() || !matchesSecret(token, run.token)) return
    const assigned = managedHarnessWorkerFor(run.userId)
    if (
      assigned?.provider !== run.worker.provider ||
      assigned.url !== run.worker.url ||
      assigned.token !== run.worker.token
    )
      return
    return run
  }

  async start(userId: string, worker: ManagedHarnessWorker, request: LocalHarnessRequest) {
    const id = randomUUID()
    const run: Run = {
      userId,
      worker,
      request,
      token: randomBytes(32).toString('hex'),
      expiresAt: Date.now() + HARNESS_TIMEOUT_MS,
      active: true,
      tail: Promise.resolve(),
    }
    this.runs.set(id, run)
    // Node's default fetch header timeout is shorter than a design run. The
    // worker may have no public events until the CLI exits.
    const dispatcher = new Agent({ headersTimeout: HARNESS_TIMEOUT_MS, bodyTimeout: HARNESS_TIMEOUT_MS })
    try {
      const response = await fetch(worker.url + (worker.provider === 'gemini-cloud' ? '/runs' : '/v1/runs'), {
        dispatcher,
        method: 'POST',
        redirect: 'error',
        headers: { Accept: harnessStream, Authorization: `Bearer ${worker.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          provider: worker.provider,
          token: run.token,
          prompt: request.prompt,
          system: request.system,
          maxTurns: request.maxTurns,
        }),
        signal: AbortSignal.any([AbortSignal.timeout(HARNESS_TIMEOUT_MS), ...(request.signal ? [request.signal] : [])]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return {
          success: false,
          text:
            response.status === 409
              ? 'Managed CLI worker is busy. Retry the task.'
              : 'Managed CLI worker is unavailable. Ask the operator to check its connection.',
          fromTondo: true,
        }
      }
      if (response.body && response.headers.get('content-type')?.split(';')[0] === harnessStream)
        return await readStream(response.body, request)
      return managedHarnessResultSchema.parse(await response.json())
    } catch {
      return {
        success: false,
        text: 'Managed CLI run failed or timed out. Check the worker before retrying; earlier canvas edits may already have completed.',
        fromTondo: true,
      }
    } finally {
      run.active = false
      await run.tail
      this.runs.delete(id)
      await dispatcher.close()
    }
  }

  async execute(
    id: string,
    token: string,
    name: string,
    input: Record<string, unknown>,
    canExecute: () => Promise<boolean>,
  ) {
    const run = this.authorized(id, token)
    if (!run || !run.request.tools.some((tool) => tool.name === name)) throw new Error('Run or tool unavailable')
    const result = run.tail.then(async () => {
      if (!this.authorized(id, token) || !(await canExecute())) throw new Error('Run access revoked')
      return run.request.execute({ type: 'tool_use', id: randomUUID(), name, input })
    })
    run.tail = result.catch(() => {})
    return result
  }
}

export const managedHarnessRuns = new ManagedHarnessRuns()
