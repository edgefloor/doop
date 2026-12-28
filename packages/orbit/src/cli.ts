#!/usr/bin/env node
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Orbit, connectMcp, type History, type Media } from './index.ts'

async function main() {
  const { values, positionals } = parseArgs({
    options: { session: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
  })
  if (values.help) {
    console.log(`orbit [--session NAME] "your prompt"
Set ORBIT_URL to a Chat Completions endpoint and ORBIT_MODEL to the model name.
ORBIT_API_KEY is optional. Set ORBIT_VISION=true for a vision model. Omit the prompt to continue an unfinished session.
For MCP set ORBIT_MCP_URL, ORBIT_MCP_TOOLS (comma-separated names) and optionally ORBIT_MCP_TOKEN.`)
    return
  }
  const { ORBIT_URL: url, ORBIT_MODEL: model, ORBIT_API_KEY: apiKey } = process.env
  if (!url || !model) throw new Error('Set ORBIT_URL and ORBIT_MODEL. See orbit --help.')
  const { ORBIT_MCP_URL: mcpUrl, ORBIT_MCP_TOKEN: token, ORBIT_MCP_TOOLS: tools } = process.env
  if (!!mcpUrl !== !!tools) throw new Error('Set both ORBIT_MCP_URL and ORBIT_MCP_TOOLS.')
  const name = values.session
  if (name !== undefined && !/^[a-zA-Z0-9_-]{1,80}$/.test(name)) throw new Error('Invalid session name.')
  const directory = join(homedir(), '.orbit', 'sessions')
  const file = name && join(directory, name + '.json')
  // Refuse to send a saved conversation to another endpoint or account.
  const connection = createHash('sha256')
    .update(JSON.stringify([url, model, apiKey, mcpUrl, token]))
    .digest('hex')
  let history: History<Media> | undefined
  if (file) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'))
      if (saved.connection !== connection) throw new Error('This session uses a different model or connection.')
      history = saved.history
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  const mcp =
    mcpUrl && tools
      ? await connectMcp(
          {
            url: mcpUrl,
            token,
            tools: tools
              .split(',')
              .map((name) => name.trim())
              .filter(Boolean),
          },
          controller.signal,
        )
      : undefined
  try {
    const agent = new Orbit({
      ...mcp,
      url,
      model,
      apiKey,
      history,
      vision: process.env.ORBIT_VISION === 'true',
      async onCheckpoint(history) {
        if (!file) return
        const temporary = file + '.' + randomUUID()
        try {
          await writeFile(temporary, JSON.stringify({ connection, history }), { mode: 0o600, flag: 'wx' })
          await rename(temporary, file)
        } finally {
          await rm(temporary, { force: true })
        }
      },
    })
    const result = await agent.run(positionals.join(' ').trim() || undefined, controller.signal)
    if (result.text) console.log(result.text)
    if (result.stop !== 'complete') {
      console.error(`Orbit stopped (${result.stop})`)
      process.exitCode = result.stop === 'aborted' ? 130 : 1
    }
  } finally {
    await mcp?.close()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
