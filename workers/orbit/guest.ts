// Runs as an unprivileged user in the sandbox. The only control channel
// is stdin/stdout. All paths, including symlinks, resolve inside the guest.
import { createInterface } from 'node:readline'
import type { WorkspaceOperation } from '../../shared/orbitExecution.ts'
import { WorkspaceRuntime } from './runtime.ts'

const cwd = '/work'
const workspace = new WorkspaceRuntime(cwd, {
  HOME: '/tmp',
  LANG: 'C.UTF-8',
  PATH: '/opt/orbit/node_modules/.bin:/usr/local/bin:/usr/bin:/bin',
  NODE_PATH: '/opt/orbit/node_modules',
  CHROME_PATH: '/usr/bin/chromium',
})
const signal = new AbortController().signal
async function execute(call: WorkspaceOperation) {
  switch (call.op) {
    case 'exec':
      return workspace.exec(call.command, call.wait, call.interactive, signal)
    case 'poll':
      return workspace.poll(call.id, call.wait, call.input, call.eof, call.stop)
    case 'read':
      return (await workspace.read(call.path, call.limit)).toString('base64')
    case 'write':
      return workspace.write(call.path, Buffer.from(call.data, 'base64'))
    case 'browse': {
      const result = await workspace.browse(call.options, signal, true)
      return { text: result.text, image: result.image.toString('base64') }
    }
    default:
      throw new Error('Unsupported workspace operation')
  }
}
await workspace.enter(signal)
const lines = createInterface({ input: process.stdin })
console.log(JSON.stringify({ ready: true }))
for await (const line of lines) {
  try {
    const value = await execute(JSON.parse(line))
    console.log(JSON.stringify({ value, pending: workspace.pendingProcesses }))
  } catch (error) {
    console.log(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Operation failed',
        pending: workspace.pendingProcesses,
      }),
    )
  }
}
await workspace.close()
