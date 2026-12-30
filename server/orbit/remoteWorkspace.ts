import { WorkspaceLost } from './recovery.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { ExecutionScope, WorkspaceOperation } from '../../shared/orbitExecution.ts'
import type { WorkspaceRuntime } from '../../workers/orbit/runtime.ts'
import { workerCall, type Worker } from './workers.ts'

export interface WorkspaceBackend extends Pick<
  WorkspaceRuntime,
  'active' | 'pendingProcesses' | 'exec' | 'poll' | 'browse' | 'write' | 'read' | 'enter' | 'close'
> {
  readonly isolated: boolean
  exists(): Promise<boolean>
  checkpoint?(): Promise<void>
}

const command = z
  .object({
    id: z.string().uuid(),
    running: z.boolean(),
    exitCode: z.number().nullable(),
    signal: z.string().nullable(),
    output: z.string().max(17000),
    log: z.string().optional(),
    logTruncated: z.boolean(),
  })
  .transform((result) => ({ ...result, log: result.log }))
const reply = z.object({ pending: z.boolean(), error: z.string().optional(), value: z.unknown().optional() })
type Lease = { id: string; token: string; state: string }

export class RemoteWorkspace implements WorkspaceBackend {
  readonly isolated = true
  private worker: Worker
  private scope: ExecutionScope
  private controller: AbortController
  private heartbeat?: NodeJS.Timeout
  private idle?: NodeJS.Timeout
  private releasing?: Promise<void>
  private lease?: Lease
  private existing = false
  private authorize: () => Promise<void>
  private queued: () => void
  active = false
  pendingProcesses = false

  constructor(
    worker: Worker,
    scope: ExecutionScope,
    controller: AbortController,
    authorize: () => Promise<void>,
    queued: () => void,
  ) {
    this.worker = worker
    this.scope = scope
    this.controller = controller
    this.authorize = authorize
    this.queued = queued
  }

  async exists() {
    this.existing = true
    return workerCall<boolean>(this.worker, 'exists', { scope: this.scope }, this.controller.signal)
  }

  private async renew(lease: Lease) {
    await this.authorize()
    if (this.lease !== lease) throw new Error('Workspace closed')
    return workerCall<string>(
      this.worker,
      'renew',
      lease,
      AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
    )
  }

  async enter(signal: AbortSignal) {
    if (this.active && this.lease) return
    if (this.releasing) await this.releasing
    await this.authorize()
    if (this.lease) throw new Error('Workspace already opening')
    try {
      const lease = await workerCall<Lease>(this.worker, 'open', { scope: this.scope, existing: this.existing }, signal)
      this.lease = lease
      if (lease.state === 'queued') this.queued()
      while (lease.state !== 'running') {
        await delay(lease.state === 'queued' ? 1000 : 250, undefined, { signal })
        lease.state = await this.renew(lease)
      }
      this.active = true
      this.heartbeat = setInterval(() => {
        void this.renew(lease).catch(() => {
          if (this.lease === lease) this.controller.abort(new WorkspaceLost())
        })
      }, 15000)
      this.heartbeat.unref()
    } catch (error) {
      await this.close()
      throw error
    }
  }

  private async call(op: WorkspaceOperation, signal = this.controller.signal) {
    if (!this.active) throw new Error('Workspace is not open')
    clearTimeout(this.idle)
    this.idle = undefined
    if (!this.lease) await this.enter(signal)
    let result
    try {
      result = reply.parse(await workerCall(this.worker, 'call', { ...this.lease, op }, signal))
    } catch (error) {
      this.controller.abort(new WorkspaceLost())
      throw error
    }
    this.pendingProcesses = result.pending
    if (result.error !== undefined) throw new Error(result.error.slice(0, 2000))
    return result.value
  }
  async exec(script: string, wait: number, interactive: boolean, signal: AbortSignal) {
    return command.parse(await this.call({ op: 'exec', command: script, wait, interactive }, signal))
  }
  async poll(id: string, wait: number, input?: string, eof?: boolean, stop?: boolean) {
    return command.parse(await this.call({ op: 'poll', id, wait, input, eof, stop }))
  }
  async read(path: string, limit: number) {
    const data = await this.call({ op: 'read', path, limit: Math.min(limit, 32 * 1024 * 1024) })
    if (typeof data !== 'string' || Buffer.byteLength(data, 'base64') > limit) throw new Error('Invalid workspace file')
    return Buffer.from(data, 'base64')
  }
  async write(path: string, bytes: Buffer | string) {
    const data = Buffer.from(bytes)
    await this.call({ op: 'write', path, data: data.toString('base64') })
    return { path, bytes: data.length }
  }
  async browse(options: Parameters<WorkspaceRuntime['browse']>[0], signal: AbortSignal) {
    const { image, text } = z
      .object({ text: z.string().max(16000), image: z.string().max(16000000) })
      .parse(await this.call({ op: 'browse', options }, signal))
    return { image: Buffer.from(image, 'base64'), text }
  }
  async checkpoint() {
    if (!this.lease || this.pendingProcesses || this.idle) return
    try {
      await this.authorize()
      await workerCall(this.worker, 'call', { ...this.lease, op: { op: 'save' } }, this.controller.signal)
      this.existing = true
      // Only a settled checkpoint can give up its slot. Model-only turns
      // don't extend it. Recovery must still require the saved workspace.
      this.idle = setTimeout(() => void this.release(), 5 * 60000)
      this.idle.unref()
    } catch (error) {
      this.controller.abort(new WorkspaceLost())
      throw error
    }
  }
  private release() {
    clearTimeout(this.idle)
    this.idle = undefined
    clearInterval(this.heartbeat)
    const lease = this.lease
    if (lease) {
      this.lease = undefined
      this.releasing = workerCall<void>(
        this.worker,
        'close',
        { ...lease, discard: this.controller.signal.aborted },
        AbortSignal.timeout(75000),
      ).catch(() => {})
    }
    return this.releasing
  }
  async close() {
    this.active = false
    await this.release()
  }
}
