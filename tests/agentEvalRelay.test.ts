import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENTS, tondoAgent, type RunContext } from '../scripts/agent-eval/agents.ts'

// Exercise the entire relay adapter without relying on an installed CLI or
// inheriting any real MCP, account or model configuration.
it.skipIf(process.platform === 'win32')(
  'routes Codex through the Orbit job with only its scoped bearer token',
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tondo-relay-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    })
    vi.stubEnv('PATH', dir)
    const job = { id: 'check', token: 'scoped', prompt: 'create a poster', system: 'Use "tondo".\nReview the render.' }
    writeFileSync(
      path.join(dir, 'codex'),
      `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    console.log(JSON.stringify({ type: 'turn.completed', usage: { reasoning_output_tokens: 17 } }))
    fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({
      args, input: fs.readFileSync(0,'utf8'), token: process.env.TONDO_AGENT_EVAL_KEY
    }))`,
      { mode: 0o700 },
    )
    const api = vi.fn(async (_method: string, route: string, _body: unknown) =>
      route.endsWith('/poll') ? { job } : {},
    )
    const runner = tondoAgent('codex')
    const ctx: RunContext = {
      dir,
      api: api as RunContext['api'],
      signal: new AbortController().signal,
      prompt: 'card',
      canvasId: 'demo',
      key: 'broad',
      mcp: 'http://127.0.0.1:8080/run',
    }
    const result = await runner.run(ctx)
    const record = () => JSON.parse(readFileSync(path.join(dir, 'codex.json'), 'utf8'))
    expect(record()).toEqual({
      model: 'gpt-6.3-astra',
      effort: 'high',
      tools: 'orbit-relay',
      reasoningOutputTokens: 17,
    })
    expect(result.ok).toBe(true)
    const { args, input, token } = JSON.parse(result.text!)
    expect(input).toBe(job.prompt)
    expect(token).toBe(job.token)
    expect(args).toContain('mcp_servers.tondo.url="http://127.0.0.1:8080/run/local-agent/mcp/check"')
    expect(args).toContain('developer_instructions=' + JSON.stringify(job.system))
    expect(args).toContain('--ignore-user-config')
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-6.3-astra')
    expect(args).toContain('model_reasoning_effort="high"')
    expect(args.join(' ')).not.toContain('broad')
    expect(args.join(' ')).not.toContain(job.token)
    expect(api).toHaveBeenLastCalledWith(
      'POST',
      '/api/local-agent/finish/check',
      expect.objectContaining({ success: true, text: result.text }),
    )
    const direct = await AGENTS.find((agent) => agent.id === 'codex')!.run(ctx)
    const actual = JSON.parse(direct.text!)
    expect(actual.args[actual.args.indexOf('-m') + 1]).toBe('gpt-6.3-astra')
    expect(actual.args).toContain('model_reasoning_effort="high"')
    expect(actual.token).toBe(ctx.key)
    expect(actual.input).toBe(ctx.prompt)
    expect(actual.args.some((arg: string) => arg.startsWith('developer_instructions='))).toBe(false)
    expect(record().tools).toBe('public-mcp')
  },
)
