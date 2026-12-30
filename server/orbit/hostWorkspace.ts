import { hostExecutablePath } from '../env.ts'
import { spawn } from 'node:child_process'
import { toUSVString } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { mkdir, open, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Page } from 'puppeteer-core'
import { setTimeout as delay } from 'node:timers/promises'

// The resident already orders work on a canvas. Bound live OS resources
// across canvases, never hold capacity for a conversation or a model turn.
// Waiting for another slot can deadlock a batch that needs to poll or stop
// an existing process, so report saturation before starting any work.
let runningCommands = 0
let openBrowsers = 0

const OUTPUT = 16_000
const MAX_LOG = 4 * 1024 * 1024

function command(cwd: string, script: string, interactive: boolean, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const id = randomUUID()
  const log = '.orbit-' + id + '.log'
  const child = spawn('/bin/sh', ['-c', script], {
    cwd,
    env,
    detached: true,
    stdio: 'pipe',
  })
  const stream = createWriteStream(join(cwd, log), { flags: 'wx', mode: 0o600 })
  let logError = false
  stream.on('error', () => {
    logError = true
  })
  let size = 0
  let pending = ''
  let omitted = 0
  const collect = (chunk: string) => {
    pending += chunk
    if (pending.length > OUTPUT) {
      // Preserve the command header and latest diagnostics across chunks.
      omitted += pending.length - OUTPUT
      pending = pending.slice(0, OUTPUT / 2) + pending.slice(-OUTPUT / 2)
    }
    const bytes = Buffer.byteLength(chunk)
    if (size < MAX_LOG && !logError)
      stream.write(size + bytes <= MAX_LOG ? chunk : Buffer.from(chunk).subarray(0, MAX_LOG - size))
    size += bytes
  }
  child.stdout.setEncoding('utf8').on('data', collect)
  child.stderr.setEncoding('utf8').on('data', collect)
  child.stdin.on('error', () => {}) // The program may close stdin before the next write.
  if (!interactive) child.stdin.end()
  let finished = false
  let exitCode: number | null = null
  let killedBy: string | null = null
  let stopping: Promise<void> | undefined
  const send = (sig: NodeJS.Signals) => {
    if (!child.pid) return false
    try {
      process.kill(-child.pid, sig)
      return true
    } catch {
      return false
    }
  }
  function stop() {
    return (stopping ??= (async () => {
      if (send('SIGTERM')) {
        await delay(350)
        send('SIGKILL')
      }
    })())
  }
  const abort = () => void stop()
  signal.addEventListener('abort', abort, { once: true })
  const done = new Promise<void>((resolve) => {
    child.once('error', (err) => collect(err.message))
    // A shell may exit before a background child closes its copy of stdout.
    child.once('exit', () => {
      void stop()
      // A detached descendant can keep a pipe open after the group exits.
      const timeout = setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
      }, 1000)
      child.once('close', () => clearTimeout(timeout))
    })
    child.once('close', (code, sig) => {
      exitCode = code
      killedBy = sig
      signal.removeEventListener('abort', abort)
      stream.end(() => {
        runningCommands--
        finished = true
        resolve()
      })
    })
  })
  runningCommands++

  return {
    id,
    async close() {
      await stop()
      await done
    },
    async poll(wait: number, input?: string, eof?: boolean) {
      if (input && !child.stdin.writable) throw new Error('stdin is closed')
      if (input) child.stdin.write(input)
      if (eof) child.stdin.end()
      if (!finished && wait) {
        const timer = new AbortController()
        await Promise.race([done, delay(wait, undefined, { signal: timer.signal })])
        timer.abort()
      }
      const output = omitted
        ? pending.slice(0, OUTPUT / 2) + '\n[… ' + omitted + ' characters omitted …]\n' + pending.slice(OUTPUT / 2)
        : pending
      pending = ''
      omitted = 0
      return {
        id,
        running: !finished,
        exitCode,
        signal: killedBy,
        // A truncation boundary can bisect a UTF-16 surrogate pair.
        output: toUSVString(output),
        log: logError ? undefined : log,
        logTruncated: size > MAX_LOG,
      }
    },
  }
}

/** Direct execution, intentionally with the OS user's normal filesystem and network access. */
export class HostWorkspace {
  readonly directory: string
  private page?: Page
  private opened = false
  private processes = new Map<string, ReturnType<typeof command>>()
  private readonly env: NodeJS.ProcessEnv
  private constructor(directory: string, env: NodeJS.ProcessEnv) {
    this.directory = directory
    this.env = env
  }

  static forThread(root: string, scope: readonly string[], chrome: string | null) {
    const directory = resolve(root, createHash('sha256').update(JSON.stringify(scope)).digest('hex'))
    return new HostWorkspace(directory, {
      PATH: hostExecutablePath(),
      HOME: directory,
      LANG: 'C.UTF-8',
      NODE_PATH: fileURLToPath(new URL('../../node_modules', import.meta.url)),
      ...(chrome && { CHROME_PATH: chrome }),
    })
  }

  // An exited command whose result the model has yet to collect is also
  // uncertain after a restart. No process handle is valid in a new server.
  get pendingProcesses() {
    return this.processes.size > 0
  }

  get active() {
    return this.opened
  }

  async enter(signal: AbortSignal) {
    if (process.platform === 'win32' || process.getuid?.() === 0)
      throw new Error('Host workspaces require a non-root Unix service account.')
    signal.throwIfAborted()
    if (this.opened) return
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    this.opened = true
  }

  async close() {
    this.opened = false
    await Promise.all([
      this.page
        ?.browser()
        .close()
        .catch(() => {}),
      ...[...this.processes.values()].map((p) => p.close()),
    ])
    this.page = undefined
    this.processes.clear()
  }

  async browse(
    options: { url?: string; path?: string; script?: string; width?: number; height?: number },
    signal: AbortSignal,
    noSandbox: boolean,
  ) {
    const { url, path, script, width, height } = options
    signal.throwIfAborted()
    if (!this.page || this.page.isClosed() || !this.page.browser().connected) {
      if (!this.env.CHROME_PATH) throw new Error('Set CHROME_PATH to a local Chromium executable.')
      await this.page
        ?.browser()
        .close()
        .catch(() => {})
      const { default: puppeteer } = await import('puppeteer-core')
      signal.throwIfAborted()
      if (openBrowsers >= 2) throw new Error('Both host browsers are in use. No browser started. Try again later.')
      openBrowsers++
      let browser
      try {
        browser = await puppeteer.launch({
          executablePath: this.env.CHROME_PATH,
          env: this.env,
          signal,
          timeout: 15000,
          protocolTimeout: 30000,
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
          args: noSandbox ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
        })
      } catch (error) {
        openBrowsers--
        throw error
      }
      if (!browser.connected) {
        openBrowsers--
        throw new Error('Host browser disconnected during launch.')
      }
      browser.once('disconnected', () => {
        openBrowsers--
      })
      try {
        this.page = await browser.newPage()
        await this.page.setViewport({ width: 1280, height: 800 })
      } catch (error) {
        await browser.close()
        throw error
      }
    }
    const page = this.page
    if (width || height)
      await page.setViewport({
        width: width ?? page.viewport()?.width ?? 1280,
        height: height ?? page.viewport()?.height ?? 800,
      })
    if (url || path)
      await page.goto(path ? pathToFileURL(await this.path(path)).href : url!, {
        waitUntil: 'domcontentloaded',
        timeout: 20000,
      })
    const result = script ? await page.evaluate(script) : undefined
    const text = JSON.stringify({ url: page.url(), title: await page.title(), result }).slice(0, OUTPUT)
    const image = await page.screenshot({ type: 'jpeg', quality: 90 })
    return { image: Buffer.from(image), text }
  }

  async exec(script: string, wait: number, interactive: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    if (runningCommands >= 8) throw new Error('8 host commands active. Poll or stop a command before starting another.')
    if (this.processes.size >= 64) throw new Error('Collect pending command results with workspace_process first.')
    const p = command(this.directory, script, interactive, this.env, signal)
    this.processes.set(p.id, p)
    return this.poll(p.id, wait)
  }

  async poll(id: string, wait: number, input?: string, eof?: boolean, stop?: boolean) {
    const p = this.processes.get(id)
    if (!p) throw new Error('Unknown or finished process')
    if (stop) await p.close()
    const result = await p.poll(wait, input, eof)
    if (!result.running) {
      await p.close()
      this.processes.delete(id)
    }
    return result
  }

  // Paths supplied to file transfer tools are relative. Shell access is independent.
  private async path(name: string) {
    const path = resolve(this.directory, name)
    const root = await realpath(this.directory)
    if (!path.startsWith(this.directory + sep) || !((await realpath(dirname(path))) + sep).startsWith(root + sep))
      throw new Error('Use a relative workspace path')
    return path
  }
  async read(name: string, limit: number) {
    const file = await open(await this.path(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > limit) throw new Error('Expected a regular file up to ' + limit + ' bytes')
      const data = Buffer.alloc(stat.size)
      let n = 0
      while (n < data.length) {
        const { bytesRead } = await file.read(data, n, data.length - n, null)
        if (!bytesRead) throw new Error('File changed during read')
        n += bytesRead
      }
      return data
    } finally {
      await file.close()
    }
  }
  async write(name: string, bytes: Buffer | string) {
    const file = await open(
      await this.path(name),
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    )
    try {
      await file.writeFile(bytes)
    } finally {
      await file.close()
    }
    return { path: name, bytes: Buffer.byteLength(bytes) }
  }
}
