import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { z } from 'zod'
import {
  matchesSecret,
  HARNESS_TIMEOUT_MS,
  managedHarnessJobSchema,
  httpOrigin,
  type ManagedHarnessJob,
} from '../shared/managedHarness.ts'

const cliResultSchema = z.object({ response: z.string().max(100_000), error: z.unknown().optional() })
type Result = { success: boolean; text: string }
type Runner = (job: ManagedHarnessJob, origin: string, signal: AbortSignal) => Promise<Result>

/** Highest-precedence CLI settings. Only the run's Tondo tools are available. */
export function geminiWorkerSettings(job: ManagedHarnessJob, origin: string) {
  return {
    security: {
      auth: { selectedType: 'oauth-personal', enforcedType: 'oauth-personal' },
      folderTrust: { enabled: false },
      disableYoloMode: true,
    },
    general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
    model: { maxSessionTurns: job.maxTurns },
    tools: { core: [] },
    admin: { extensions: { enabled: false } },
    skills: { enabled: false },
    hooksConfig: { enabled: false },
    experimental: { enableAgents: false },
    telemetry: { enabled: false },
    mcp: { allowed: ['tondo'] },
    mcpServers: {
      tondo: {
        httpUrl: `${httpOrigin(origin)}/gemini-cloud/mcp/${job.id}`,
        headers: { Authorization: `Bearer ${job.token}` },
        trust: true,
        timeout: 120_000,
      },
    },
  }
}

async function cliSpec(job: ManagedHarnessJob, origin: string, directory: string) {
  const url = httpOrigin(origin) + '/managed-harness/mcp/' + job.id
  const settings = join(directory, 'settings.json')
  const system = join(directory, 'system.md')
  await writeFile(system, job.system, { mode: 0o600 })
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', NO_BROWSER: 'true' }
  switch (job.provider) {
    case 'codex-cloud': {
      // Keep user configuration, unrelated MCP servers and native execution
      // tools out of the credential-bearing process. The guest owns execution.
      const off = [
        'shell_tool',
        'unified_exec',
        'apps',
        'plugins',
        'browser_use',
        'in_app_browser',
        'computer_use',
        'image_generation',
        'hooks',
        'multi_agent',
        'multi_agent_v2',
      ]
      const args = [
        'exec',
        '--json',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--sandbox',
        'read-only',
        '-m',
        'gpt-6.3-astra',
        '-c',
        'model_reasoning_effort="high"',
        ...off.flatMap((f) => ['--disable', f]),
        '-c',
        'web_search="disabled"',
        '-c',
        'developer_instructions=' + JSON.stringify(job.system),
        '-c',
        'mcp_servers.tondo.url=' + JSON.stringify(url),
        '-c',
        'mcp_servers.tondo.bearer_token_env_var="TONDO_RUN_TOKEN"',
        '-c',
        'mcp_servers.tondo.required=true',
        '-c',
        'mcp_servers.tondo.default_tools_approval_mode="approve"',
        '-',
      ]
      env.TONDO_RUN_TOKEN = job.token
      return { executable: 'codex', args, env, input: job.prompt }
    }
    case 'claude-cloud': {
      const config = join(directory, 'mcp.json')
      await writeFile(
        config,
        JSON.stringify({
          mcpServers: { tondo: { type: 'http', url, headers: { Authorization: 'Bearer ' + job.token } } },
        }),
        { mode: 0o600 },
      )
      await writeFile(settings, JSON.stringify({ disableAllHooks: true }), { mode: 0o600 })
      const args = [
        '-p',
        '--output-format',
        'json',
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--tools',
        '',
        '--allowedTools',
        'mcp__tondo__*',
        '--permission-mode',
        'dontAsk',
        '--disable-slash-commands',
        '--no-chrome',
        '--settings',
        settings,
        '--mcp-config',
        config,
        '--append-system-prompt-file',
        system,
        '--no-session-persistence',
        '--max-turns',
        String(job.maxTurns),
      ]
      return { executable: 'claude', args, env, input: job.prompt }
    }
    default:
      await writeFile(settings, JSON.stringify(geminiWorkerSettings(job, origin)), { mode: 0o600 })
      env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settings
      env.GEMINI_SYSTEM_MD = system
      return {
        executable: 'gemini',
        args: ['--prompt', 'Complete the task supplied on stdin.', '--output-format', 'json'],
        env,
        input: job.prompt,
      }
  }
}

function finalMessage(job: ManagedHarnessJob, output: string) {
  const text = z.string().max(100_000)
  if (job.provider === 'claude-cloud')
    return z.object({ type: z.literal('result'), is_error: z.literal(false), result: text }).parse(JSON.parse(output))
      .result
  if (job.provider === 'codex-cloud') {
    let last: string | undefined
    let completed = false
    for (const line of output.trim().split('\n')) {
      const event = JSON.parse(line)
      if (event.type === 'error' || event.type === 'turn.failed') throw new Error('CLI error')
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') last = text.parse(event.item.text)
      if (event.type === 'turn.completed') completed = true
    }
    if (!completed || last === undefined) throw new Error('Incomplete turn')
    return last
  }
  const result = cliResultSchema.parse(JSON.parse(output))
  if (result.error) throw new Error('CLI error')
  return result.response
}

// One account per worker. Only the provider's own CLI reads its sign-in.
export async function runManagedCli(
  job: ManagedHarnessJob,
  origin: string,
  signal: AbortSignal,
  command?: { executable: string; args: string[] },
): Promise<Result> {
  const directory = await mkdtemp(join(tmpdir(), 'tondo-harness-'))
  try {
    const spec = await cliSpec(job, origin, directory)
    if (signal.aborted) return { success: false, text: 'Managed run cancelled.' }
    return await new Promise<Result>((resolve) => {
      const child = spawn(command?.executable ?? spec.executable, [...(command?.args ?? []), ...spec.args], {
        cwd: directory,
        env: spec.env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let output = ''
      let bytes = 0
      let stopped = false
      const stop = () => {
        stopped = true
        if (child.pid && process.platform !== 'win32') {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            /* already stopped */
          }
        } else child.kill('SIGKILL')
      }
      const timeout = setTimeout(stop, HARNESS_TIMEOUT_MS - 60_000)
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) stop()
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 1_000_000) stop()
        else output += chunk
      })
      // Drain diagnostics without leaking auth links, prompts or tokens
      // into the shared application logs or a canvas summary.
      child.stderr.resume()
      child.stdin.on('error', () => {})
      child.stdin.end(spec.input)
      const cleanup = () => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', stop)
      }
      child.on('error', () => {
        cleanup()
        resolve({ success: false, text: 'CLI could not start. Check the cloud worker installation.' })
      })
      child.on('close', (code) => {
        cleanup()
        if (stopped || code !== 0) {
          resolve({
            success: false,
            text: stopped
              ? 'Managed run cancelled or exceeded its time/output limit.'
              : `CLI exited with code ${code}. Check the worker's sign-in and quota before retrying.`,
          })
          return
        }
        try {
          resolve({ success: true, text: finalMessage(job, output) })
        } catch {
          resolve({ success: false, text: 'CLI returned an invalid result.' })
        }
      })
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** One worker and one persistent credential volume per human; never a shared account pool. */
export function createManagedHarnessWorker(options: {
  provider?: ManagedHarnessJob['provider']
  token: string
  origin: string
  runner?: Runner
}) {
  if (options.token.length < 32) throw new Error('Worker token must contain at least 32 characters')
  const origin = httpOrigin(options.origin)
  const runner = options.runner ?? runManagedCli
  const app = express()
  let active: AbortController | undefined
  app.get('/healthz', (_req, res) => res.json({ ok: true }))
  app.use((req, res, next) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
    if (!matchesSecret(token, options.token)) {
      res.status(401).json({ error: 'Unauthorized' })
      return
    }
    next()
  })
  app.use(express.json({ limit: '2mb' }))
  app.post((options.provider ?? 'gemini-cloud') === 'gemini-cloud' ? '/runs' : '/v1/runs', (req, res) => {
    const parsed = managedHarnessJobSchema.safeParse(req.body)
    if (!parsed.success || (parsed.data.provider ?? 'gemini-cloud') !== (options.provider ?? 'gemini-cloud')) {
      res.status(400).json({ error: 'Invalid run' })
      return
    }
    if (active) {
      res.status(409).json({ error: 'Worker busy' })
      return
    }
    const controller = new AbortController()
    active = controller
    const cancel = () => controller.abort()
    res.on('close', cancel)
    void runner(parsed.data, origin, controller.signal)
      .then((result) => {
        if (!res.destroyed) res.json(result)
      })
      .catch(() => {
        if (!res.destroyed) res.status(500).json({ error: 'Managed worker failed' })
      })
      .finally(() => {
        res.off('close', cancel)
        active = undefined
      })
  })
  return { app, stop: () => active?.abort() }
}
