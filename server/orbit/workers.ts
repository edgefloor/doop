import { z } from 'zod'
import type { Isolation } from '../../shared/orbitExecution.ts'

const workerSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,48}$/),
  url: z.string().url(),
  token: z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/),
  users: z.array(z.string().min(1)).min(1),
  runtime: z.enum(['runsc', 'runc']).default('runsc'),
})
export type Worker = z.infer<typeof workerSchema>

export function parseWorkers(raw: string): Worker[] {
  try {
    const workers = z.array(workerSchema).max(64).parse(JSON.parse(raw))
    const users = new Set<string>()
    for (const w of workers) {
      const url = new URL(w.url)
      if (
        url.origin !== w.url ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', 'orbit-worker'].includes(url.hostname)))
      )
        throw new Error()
      for (const id of w.users) {
        if (users.has(id) || id === '*') throw new Error()
        users.add(id)
      }
    }
    for (const key of ['id', 'url', 'token'] as const)
      if (new Set(workers.map((w) => w[key])).size !== workers.length) throw new Error()
    return workers
  } catch {
    throw new Error(
      'Invalid Orbit worker configuration. Use distinct IDs, origins, keys and explicit user assignments.',
    )
  }
}

export function workerRequest(w: Worker, path: string, data: object, signal?: AbortSignal) {
  return fetch(w.url + '/v1/' + path, {
    method: 'POST',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(105000)]) : AbortSignal.timeout(105000),
    headers: { Authorization: 'Bearer ' + w.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, worker: w.id, runtime: w.runtime satisfies Isolation }),
  })
}

export async function workerCall<T>(w: Worker, path: string, data: object, signal?: AbortSignal): Promise<T> {
  const response = await workerRequest(w, path, data, signal)
  if (!response.ok) {
    if (response.status === 409) {
      const body = await response.json()
      throw new Error(body.error)
    }
    await response.body?.cancel()
    throw new Error('Orbit worker unavailable')
  }
  return response.json()
}
