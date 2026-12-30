// The same stdio lease and callbacks as codex-rs/code-mode/src/grpc_session.
// A session owns one host process. There is no network listener or inherited credential.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Duplex, Readable, Writable } from 'node:stream'
import { createClient } from '@connectrpc/connect'
import { createGrpcTransport } from '@connectrpc/connect-node'
import { CodeModeHost, OutputTruncation, type ToolCall, type Notification } from './generated/codex.code_mode.v1_pb.js'

function binary() {
  const { platform, arch } = process
  const os = { linux: 'unknown-linux-musl', darwin: 'apple-darwin', win32: 'pc-windows-msvc' }[platform as string]
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch as string]
  if (!os || !cpu) throw Error('Unsupported Codex Code Mode platform')
  const require = createRequire(import.meta.resolve('@openai/codex/package.json'))
  const pkg = require.resolve('@openai/codex-' + platform + '-' + arch + '/package.json')
  return join(
    dirname(pkg),
    'vendor',
    cpu + '-' + os,
    'bin',
    'codex-code-mode-host' + (platform === 'win32' ? '.exe' : ''),
  )
}

export async function connectHost(
  signal: AbortSignal,
  invoke: (call: ToolCall, signal: AbortSignal) => Promise<unknown>,
  notify: (notice: Notification) => void,
  cellClosed: (executionId: string) => void,
) {
  signal.throwIfAborted()
  const child = spawn(binary(), ['--listen', 'grpc+stdio://'], {
    env: {},
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const pipe = Duplex.fromWeb({ readable: Readable.toWeb(child.stdout), writable: Writable.toWeb(child.stdin) })
  const closed = new AbortController()
  const lifetime = AbortSignal.any([signal, closed.signal])
  const calls = new Map<string, AbortController>()
  const cancelled = new Set<string>()
  const pending = new Set<Promise<void>>()
  const stop = () => closed.abort()
  const shutdown = () => {
    pipe.destroy()
    child.kill()
  }
  lifetime.addEventListener('abort', shutdown, { once: true })
  child.once('error', stop)
  child.once('exit', stop)
  pipe.on('error', stop)
  const client = createClient(
    CodeModeHost,
    createGrpcTransport({
      baseUrl: 'http://localhost',
      nodeOptions: { createConnection: () => pipe },
    }),
  )
  const options = { signal: lifetime }
  const lease = client.openSession({ outputTruncation: OutputTruncation.SERVER }, options)[Symbol.asyncIterator]()
  async function close() {
    stop()
    await Promise.allSettled([...pending])
  }
  try {
    const first = await lease.next()
    if (first.done || first.value.event.case !== 'opened') throw Error('Codex did not open a session')
    const { sessionId } = first.value.event.value
    async function events() {
      while (!lifetime.aborted) {
        const next = await lease.next()
        if (next.done) break
        const { event } = next.value
        if (event.case === 'notification') {
          // As in Codex's grpc_session, delivery is local. The host's optional
          // acknowledgement RPC only validates IDs and can stall the lease.
          notify(event.value)
        } else if (event.case === 'cellClosed') {
          cellClosed(event.value.executionId)
        } else if (event.case === 'toolCallCancelled') {
          const id = event.value.invocationId
          const running = calls.get(id)
          if (running) running.abort()
          else cancelled.add(id)
        }
      }
    }
    async function dispatch(tool: ToolCall) {
      const { invocationId } = tool
      if (cancelled.delete(invocationId)) return
      const abort = new AbortController()
      calls.set(invocationId, abort)
      const current = AbortSignal.any([abort.signal, lifetime])
      try {
        let outcome
        try {
          const value = await invoke(tool, current)
          outcome = { case: 'succeeded' as const, value: { outputJson: Buffer.from(JSON.stringify(value ?? null)) } }
        } catch (e) {
          outcome = { case: 'failed' as const, value: { message: e instanceof Error ? e.message : 'Tool failed' } }
        }
        if (current.aborted) return
        try {
          await client.completeToolCall({ sessionId, invocationId, outcome }, options)
        } catch (error) {
          // A cancellation can invalidate the invocation while the RPC is in flight.
          if (!current.aborted) throw error
        }
      } finally {
        calls.delete(invocationId)
      }
    }
    async function subscribe() {
      for await (const call of client.subscribeToToolCalls({ sessionId }, options)) {
        if (lifetime.aborted) break
        if (call.heartbeat) continue
        const job = dispatch(call)
        pending.add(job)
        void job.then(
          () => pending.delete(job),
          () => {
            pending.delete(job)
            if (!lifetime.aborted) stop()
          },
        )
      }
    }
    void events().then(stop, stop)
    void subscribe().then(stop, stop)
    return { client, sessionId, options, close }
  } catch (e) {
    await close()
    throw e
  }
}
