import { afterEach, describe, expect, it, vi } from 'vitest'
import { stubEnv, unstubAllEnvs } from './envStub.ts'
import { mkdtemp, rm, writeFile, access, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createManagedHarnessWorker, runManagedCli, geminiWorkerSettings } from '../server/managedHarnessWorker.ts'
import { managedHarnessWorkerFor } from '../server/managedHarnessRuns.ts'
import { httpOrigin, type ManagedHarnessJob } from '../shared/managedHarness.ts'

const job: ManagedHarnessJob = {
  id: '1b088126-e936-4339-8c2a-e0593b629865',
  token: 'a'.repeat(64),
  prompt: 'Make a card',
  system: 'Use Tondo tools',
  maxTurns: 4,
}
const secret = 'worker-secret-'.repeat(4)
const servers: Server[] = []
const directories: string[] = []
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
afterEach(async () => {
  unstubAllEnvs()
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
  )
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function listen(app: ReturnType<typeof createManagedHarnessWorker>['app']) {
  const server = await new Promise<Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server))
  })
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('Gemini cloud worker', () => {
  it('authenticates before accepting jobs, validates input, and permits only one active run', async () => {
    let finish!: (result: { success: boolean; text: string }) => void
    const started = deferred()
    const runner = vi.fn(() => {
      started.resolve()
      return new Promise<{ success: boolean; text: string }>((resolve) => {
        finish = resolve
      })
    })
    const worker = createManagedHarnessWorker({ token: secret, origin: 'https://tondo.example', runner })
    const origin = await listen(worker.app)
    const post = (body: unknown, token = secret) =>
      fetch(`${origin}/runs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    expect((await post(job, 'wrong')).status).toBe(401)
    expect((await post({ ...job, maxTurns: 0 })).status).toBe(400)
    expect(runner).not.toHaveBeenCalled()
    const first = post(job)
    await started.promise
    expect((await post(job)).status).toBe(409)
    finish({ success: true, text: 'Done' })
    expect(await (await first).json()).toEqual({ success: true, text: 'Done' })
  })

  it('cancels the agent when the dispatcher connection disappears', async () => {
    const started = deferred()
    const cancelled = deferred()
    const worker = createManagedHarnessWorker({
      token: secret,
      origin: 'https://tondo.example',
      runner: async (_job, _origin, signal) => {
        started.resolve()
        await new Promise<void>((resolve) =>
          signal.addEventListener(
            'abort',
            () => {
              cancelled.resolve()
              resolve()
            },
            { once: true },
          ),
        )
        return { success: false, text: 'Cancelled' }
      },
    })
    const origin = await listen(worker.app)
    const controller = new AbortController()
    const request = fetch(`${origin}/runs`, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(job),
    }).catch(() => null)
    await started.promise
    controller.abort()
    await cancelled.promise
    await request
  })

  it('restricts the CLI to Google login and the assigned MCP server', () => {
    const settings = geminiWorkerSettings(job, 'https://tondo.example')
    expect(settings.security.auth).toEqual({ selectedType: 'oauth-personal', enforcedType: 'oauth-personal' })
    expect(settings.tools.core).toEqual([])
    expect(settings.mcp.allowed).toEqual(['tondo'])
    expect(settings.mcpServers.tondo.httpUrl).toBe(`https://tondo.example/gemini-cloud/mcp/${job.id}`)
    expect(settings.hooksConfig.enabled).toBe(false)
    expect(settings.admin.extensions.enabled).toBe(false)
    expect(() => httpOrigin('https://user:secret@example.com/')).toThrow()
    expect(() => httpOrigin('file:///tmp/')).toThrow()
  })

  it('runs a real child process with stdin, removes temporary credentials, and excludes worker/API secrets', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gemini-test-'))
    directories.push(directory)
    const script = join(directory, 'cli.cjs')
    await writeFile(
      script,
      `const fs = require('node:fs'); let prompt = ''; process.stdin.on('data', x => prompt += x); process.stdin.on('end', () => console.log(JSON.stringify({response: JSON.stringify({prompt, directory: process.cwd(), system: fs.readFileSync(process.env.GEMINI_SYSTEM_MD, 'utf8'), workerSecret: process.env.GEMINI_WORKER_TOKEN, apiKey: process.env.GEMINI_API_KEY})})));`,
    )
    stubEnv('GEMINI_WORKER_TOKEN', secret)
    stubEnv('GEMINI_API_KEY', 'must-not-reach-child')
    const result = await runManagedCli(job, 'https://tondo.example', new AbortController().signal, {
      executable: process.execPath,
      args: [script],
    })
    expect(result.success).toBe(true)
    const output = JSON.parse(result.text)
    expect(output).toMatchObject({ prompt: job.prompt, system: job.system })
    expect(output.workerSecret).toBeUndefined()
    expect(output.apiKey).toBeUndefined()
    await expect(access(output.directory)).rejects.toThrow()
  })

  it('fails closed on malformed output, CLI failure, and excess output', async () => {
    for (const code of ['console.log("not json")', 'process.exit(1)', 'process.stdout.write("x".repeat(1100000))']) {
      const directory = await mkdtemp(join(tmpdir(), 'gemini-test-'))
      directories.push(directory)
      const script = join(directory, 'cli.cjs')
      await writeFile(script, code)
      const result = await runManagedCli(job, 'https://tondo.example', new AbortController().signal, {
        executable: process.execPath,
        args: [script],
      })
      expect(result.success).toBe(false)
      expect(result.text.length).toBeLessThan(200)
    }
  })

  it('terminates an already-running CLI process on cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gemini-test-'))
    directories.push(directory)
    const script = join(directory, 'cli.cjs')
    const marker = join(directory, 'pid')
    await writeFile(
      script,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`,
    )
    const controller = new AbortController()
    const run = runManagedCli(job, 'https://tondo.example', controller.signal, {
      executable: process.execPath,
      args: [script],
    })
    try {
      await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toMatch(/^\d+$/))
    } finally {
      controller.abort()
    }
    expect((await run).success).toBe(false)
    const pid = Number(await readFile(marker, 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('rejects shared workers and hides configuration secrets in errors', () => {
    stubEnv('TONDO_GEMINI_CLOUD_WORKERS', JSON.stringify({ alice: { url: 'https://worker.example', token: secret } }))
    expect(managedHarnessWorkerFor('bob')).toBeUndefined()
    expect(managedHarnessWorkerFor('alice')?.url).toBe('https://worker.example')
    stubEnv(
      'TONDO_GEMINI_CLOUD_WORKERS',
      JSON.stringify({
        alice: { url: 'https://worker.example', token: secret },
        bob: { url: 'https://worker.example', token: secret },
      }),
    )
    expect(() => managedHarnessWorkerFor('alice')).toThrow('Invalid TONDO_GEMINI_CLOUD_WORKERS configuration')
  })
})

it.each(['claude-cloud', 'codex-cloud'] as const)(
  'locks %s to the assigned provider and scopes secrets to its MCP connection',
  async (provider) => {
    const runner = vi.fn(async () => ({ success: true, text: 'ok' }))
    const worker = createManagedHarnessWorker({ provider, token: secret, origin: 'https://tondo.example', runner })
    const url = await listen(worker.app)
    const post = (body: object) =>
      fetch(url + '/v1/runs', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    expect((await post(job)).status).toBe(400)
    expect((await post({ ...job, provider: 'gemini-cloud' })).status).toBe(400)
    expect((await post({ ...job, provider })).status).toBe(200)
    expect(runner).toHaveBeenCalledOnce()
    const directory = await mkdtemp(join(tmpdir(), 'harness-test-'))
    directories.push(directory)
    const script = join(directory, 'fixture.cjs')
    await writeFile(
      script,
      `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    assert(!process.env.HARNESS_TOKEN && !process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY)
    if (args[0] === 'exec') {
      assert(args.includes('shell_tool') && args.includes('--ignore-user-config') && args.includes('read-only'))
      assert(args.includes('gpt-6.3-astra') && args.includes('model_reasoning_effort="high"'))
      assert(process.env.TONDO_RUN_TOKEN === 'a'.repeat(64))
      console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message',text:process.cwd()}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    } else {
      assert(args.includes('--strict-mcp-config') && args[args.indexOf('--tools')+1] === '')
      const config = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config')+1]))
      assert.deepEqual(Object.keys(config.mcpServers), ['tondo'])
      assert(config.mcpServers.tondo.headers.Authorization === 'Bearer ' + 'a'.repeat(64))
      console.log(JSON.stringify({type:'result',is_error:false,result:process.cwd()}))
    }
  `,
    )
    stubEnv('HARNESS_TOKEN', secret)
    const answer = await runManagedCli({ ...job, provider }, 'https://tondo.example', new AbortController().signal, {
      executable: process.execPath,
      args: [script],
    })
    expect(answer.success).toBe(true)
    await expect(access(answer.text)).rejects.toThrow()
  },
)

it('streams only public Codex activity before completion and accepts a large MCP image result', async () => {
  const { managedHarnessRuns } = await import('../server/managedHarnessRuns.ts')
  const dir = await mkdtemp(join(tmpdir(), 'codex-stream-'))
  directories.push(dir)
  const script = join(dir, 'fixture.cjs')
  const gate = join(dir, 'finish')
  await writeFile(
    script,
    `
    const fs=require('node:fs')
    const send=(event)=>console.log(JSON.stringify(event))
    send({type:'turn.started'})
    send({type:'item.completed',item:{type:'reasoning',text:'private reasoning'}})
    send({type:'item.completed',item:{type:'mcp_tool_call',arguments:{secret:'private input'},result:'a'.repeat(1200000)}})
    process.stdout.write('{"type":"item.comple')
    setTimeout(()=>{
      process.stdout.write('ted","item":{"type":"agent_message","phase":"commentary","text":"Checking the layout"}}\\n')
      const timer=setInterval(()=>{
        if (!fs.existsSync(${JSON.stringify(gate)})) return
        clearInterval(timer)
        send({type:'item.completed',item:{type:'agent_message',text:'Done'}})
        process.stdout.write(JSON.stringify({type:'turn.completed'}))
      },10)
    },10)
  `,
  )
  const worker = createManagedHarnessWorker({
    provider: 'codex-cloud',
    token: secret,
    origin: 'https://tondo.example',
    runner: (job, origin, signal, progress) =>
      runManagedCli(job, origin, signal, { executable: process.execPath, args: [script] }, progress),
  })
  const url = await listen(worker.app)
  const assigned = { provider: 'codex-cloud' as const, token: secret, url }
  stubEnv('TONDO_MANAGED_HARNESSES', JSON.stringify({ alice: assigned }))
  const seen: unknown[] = []
  const controller = new AbortController()
  const running = managedHarnessRuns.start('alice', assigned, {
    canvasId: 'test',
    prompt: job.prompt,
    system: job.system,
    maxTurns: 2,
    tools: [],
    execute: vi.fn(),
    signal: controller.signal,
    progress: (event) => seen.push(event),
  })
  try {
    await vi.waitFor(
      () =>
        expect(seen).toEqual([
          { type: 'started' },
          { type: 'waiting' },
          { type: 'commentary', text: 'Checking the layout' },
        ]),
      { timeout: 5000 },
    )
    await writeFile(gate, 'ok')
    expect(await running).toEqual({ success: true, text: 'Done' })
  } finally {
    controller.abort()
    await running
  }
})
