import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { WorkspaceOperation } from '../../shared/orbitExecution.ts'
import type { WorkerConfig } from './config.ts'

const docker = promisify(execFile)
const label = (name: string) => 'tondo.orbit.worker=' + name
export const wireLimit = 48 * 1024 * 1024

// Only the trusted worker constructs Docker arguments. Never forward a
// runtime, image, mount, host path or environment supplied by a caller.
export function launchArgs(c: WorkerConfig, name: string) {
  return [
    'create',
    '--pull=never',
    '--rm',
    '-i',
    '--init',
    '--name',
    name,
    '--label',
    label(c.name),
    '--runtime',
    c.runtime,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=1000:1000',
    '--pids-limit=256',
    '--memory=' + c.memoryMB + 'm',
    '--memory-swap=' + c.memoryMB + 'm',
    '--cpus=' + c.cpus,
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=256m,mode=1777',
    '--tmpfs',
    '/work:rw,exec,nosuid,nodev,size=' + c.storageMB + 'm,uid=1000,gid=1000,mode=0700',
    '--shm-size=128m',
    '--log-driver=none',
    c.image,
  ]
}

export async function recoverContainers(c: WorkerConfig) {
  const { stdout } = await docker('docker', ['ps', '-aq', '--filter', 'label=' + label(c.name)], { timeout: 15000 })
  const ids = stdout.trim().split(/\s+/).filter(Boolean)
  if (ids.length) await docker('docker', ['rm', '-f', ...ids], { timeout: 30000 })
  const info = await docker('docker', ['info', '--format', '{{json .Runtimes}}'], { timeout: 15000 })
  if (!Object.hasOwn(JSON.parse(info.stdout), c.runtime)) throw new Error('Missing Orbit runtime: ' + c.runtime)
  await docker('docker', ['image', 'inspect', c.image], { timeout: 15000 })
}

export interface Sandbox {
  start(restore: boolean): Promise<void>
  execute(op: WorkspaceOperation): Promise<unknown>
  save(staging: string): Promise<{ bytes: number; files: string[]; digest: string }>
  destroy(): Promise<void>
}

// One outstanding request per guest. Treat all output, including stdout
// written directly by guest code, as untrusted. Never evaluate guest data.
export class DockerSandbox implements Sandbox {
  private name = 'orbit-' + randomUUID()
  private config: WorkerConfig
  private archive: string
  private proc?: ChildProcessWithoutNullStreams
  private next?: (response: unknown) => void
  private reject?: (err: Error) => void
  private failed = false
  private creating?: Promise<unknown>

  constructor(config: WorkerConfig, archive: string) {
    this.config = config
    this.archive = archive
  }

  private receive() {
    return new Promise<unknown>((resolve, reject) => {
      if (this.failed || this.next) return reject(new Error('Workspace channel unavailable'))
      const timer = setTimeout(() => this.fail(), 90000)
      this.reject = reject
      this.next = (answer) => {
        clearTimeout(timer)
        this.next = this.reject = undefined
        resolve(answer)
      }
    })
  }
  private fail() {
    this.failed = true
    this.reject?.(new Error('Workspace disconnected'))
    this.next?.(null)
  }
  async start(restore: boolean) {
    // Wait for creation even when canceled. A late docker run could otherwise
    // outlive both its client and an earlier docker rm.
    this.creating = docker('docker', launchArgs(this.config, this.name), { timeout: 30000 })
    await this.creating
    if (this.failed) throw new Error('Workspace stopped')
    const ready = this.receive()
    const p = (this.proc = spawn('docker', ['start', '-ai', this.name]))
    p.on('error', () => this.fail())
    p.once('close', () => this.fail())
    p.stdin.on('error', () => this.fail())
    p.stderr.resume()
    let bytes = 0
    const chunks: Buffer[] = []
    p.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (this.failed || !this.next || bytes > wireLimit) return this.fail()
      chunks.push(chunk)
      if (chunk.at(-1) !== 10) return
      try {
        this.next(JSON.parse(Buffer.concat(chunks).toString()))
      } catch {
        this.fail()
      }
      bytes = chunks.length = 0
    })
    const answer = await ready
    if (!answer || typeof answer !== 'object' || !('ready' in answer) || answer.ready !== true)
      throw new Error('Invalid sandbox handshake')
    if (restore) await this.transfer()
  }
  async execute(op: WorkspaceOperation) {
    const result = this.receive()
    this.proc!.stdin.write(JSON.stringify(op) + '\n')
    return result
  }

  // Never unpack guest files on the worker. A bounded tar stream moves
  // between the private store and a fresh guest, with no host bind mount.
  private async transfer(tmp?: string) {
    const hash = createHash('sha256')
    const restore = tmp === undefined
    const p = spawn(
      'docker',
      [
        'exec',
        ...(restore ? ['-i'] : []),
        this.name,
        'tar',
        '-C',
        '/work',
        ...(restore ? ['--no-same-owner', '-xf', '-'] : ['-cf', '-', '.']),
      ],
      { timeout: 60000 },
    )
    p.stderr.resume()
    let bytes = 0
    const exit = once(p, 'close')
    try {
      if (restore) p.stdout.resume()
      else p.stdin.end()
      const limit = this.config.storageMB * 1024 * 1024
      const stream = restore
        ? pipeline(
            createReadStream(this.archive).on('data', (chunk) => {
              hash.update(chunk)
            }),
            p.stdin,
          )
        : pipeline(
            p.stdout,
            async function* (source) {
              for await (const chunk of source) {
                bytes += chunk.length
                hash.update(chunk)
                if (bytes > limit) throw new Error('Workspace storage quota exceeded')
                yield chunk
              }
            },
            createWriteStream(tmp, { mode: 0o600, flush: true }),
          )
      const [[code]] = await Promise.all([exit, stream])
      if (code !== 0 || (!restore && !bytes)) throw new Error('Workspace transfer failed')
      const digest = hash.digest('hex')
      const expected = /[.]([a-f0-9]{64})[.]tar$/.exec(this.archive)?.[1]
      if (restore && expected && digest !== expected) throw new Error('Workspace archive checksum mismatch')
      return { bytes, digest }
    } catch (error) {
      if (tmp) await rm(tmp, { force: true })
      throw error
    } finally {
      p.kill()
    }
  }
  async save(staging: string) {
    const { stdout } = await docker('docker', ['exec', this.name, 'find', '/work', '-type', 'f', '-printf', '%P\\0'], {
      timeout: 5000,
      maxBuffer: 128 * 1024,
    }).catch(() => ({ stdout: '' }))
    const files = stdout
      .split('\0')
      .filter((s) => s && !s.startsWith('.orbit-') && s.length <= 256)
      .slice(0, 100)
    return { ...(await this.transfer(staging)), files }
  }
  async destroy() {
    this.fail()
    await this.creating?.catch(() => {})
    try {
      await docker('docker', ['rm', '-f', this.name], { timeout: 15000 })
    } catch {
      const { stdout } = await docker('docker', ['ps', '-aq', '--filter', 'name=^/' + this.name + '$'], {
        timeout: 5000,
      })
      if (stdout.trim()) throw new Error('Sandbox removal failed')
    } finally {
      this.proc?.stdin.destroy()
      this.proc?.kill('SIGKILL')
    }
  }
}
