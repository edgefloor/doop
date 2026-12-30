import { createServer } from 'node:http'
import { browserOptions } from '../server/resident/workspace.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect } from 'vitest'
import { HostWorkspace } from '../server/orbit/hostWorkspace.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { env } from '../server/env.ts'

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'inspects local HTML, keeps a live tab and returns actual pixels',
  async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orbit-browser-'))
    const w = HostWorkspace.forThread(dir, ['browser'], findBrowserPath())
    onTestFinished(async () => {
      await w.close()
      await rm(dir, { recursive: true, force: true })
    })
    const signal = new AbortController().signal
    await w.enter(signal)
    await w.write('demo.html', '<title>Demo</title><button onclick="this.textContent=42">Go</button>')
    const first = await w.browse({ path: 'demo.html', width: 390, height: 700 }, signal, env.CHROME_NO_SANDBOX)
    expect(first.text).toContain('Demo')
    const next = await w.browse(
      { script: 'document.querySelector("button").click(); [innerWidth,document.body.innerText]' },
      signal,
      env.CHROME_NO_SANDBOX,
    )
    expect(JSON.parse(next.text).result).toEqual([390, '42'])
    expect(next.image.length).toBeGreaterThan(1000)
    expect(next.image.equals(first.image)).toBe(false)

    const local = createServer((_req, res) => res.end('<title>Loopback</title>'))
    await new Promise<void>((ready) => local.listen(0, '127.0.0.1', ready))
    onTestFinished(() => {
      local.close()
    })
    const address = local.address()
    if (!address || typeof address === 'string') throw new Error('Missing local server')
    const options = browserOptions.parse({ url: 'http://127.0.0.1:' + address.port })
    expect((await w.browse(options, signal, env.CHROME_NO_SANDBOX)).text).toContain('Loopback')
    expect(browserOptions.safeParse({ url: 'http://nas:8080' }).success).toBe(true)
    expect(browserOptions.safeParse({ url: 'file:///etc/hosts' }).success).toBe(false)
  },
  30000,
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'shares browser capacity across canvases and releases it on close',
  async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orbit-browsers-'))
    const open = (id: string) => HostWorkspace.forThread(dir, [id], findBrowserPath())
    const first = open('first')
    const second = open('second')
    const third = open('third')
    const workspaces = [first, second, third]
    onTestFinished(async () => {
      await Promise.all(workspaces.map((w) => w.close()))
      await rm(dir, { recursive: true, force: true })
    })
    const signal = new AbortController().signal
    for (const w of workspaces) await w.enter(signal)
    const browse = (w: HostWorkspace) => w.browse({ script: 'document.title = "ready"' }, signal, env.CHROME_NO_SANDBOX)
    await browse(first)
    await browse(second)
    await expect(browse(third)).rejects.toThrow('Both host browsers are in use')
    await first.close()
    expect((await browse(third)).text).toContain('ready')
  },
  30000,
)
