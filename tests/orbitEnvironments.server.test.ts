import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createManagedHarnessWorker } from '../server/managedHarnessWorker.ts'
import { until } from './support/until.ts'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Client, startServer } from './harness.ts'
import { workerConfig } from '../workers/orbit/config.ts'
import { workerServer } from '../workers/orbit/http.ts'
import { ExecutionManager } from '../workers/orbit/manager.ts'
import type { OrbitActivity } from '../shared/types.ts'

it('enforces workspace access and keeps an unverified managed edit reviewable after restart', async () => {
  const data = mkdtempSync(join(tmpdir(), 'tondo-worker-api-'))
  const config = workerConfig({ ORBIT_DATA: data, ORBIT_WORKER_TOKEN: randomBytes(32).toString('hex') })
  const commands: string[] = []
  const manager = new ExecutionManager(config, () => ({
    start: async () => {},
    execute: async (op) => {
      if (op.op === 'write') commands.push(op.path)
      return { pending: false, value: {} }
    },
    save: async (archive) => {
      writeFileSync(archive, 'private')
      return { bytes: 7, digest: createHash('sha256').update('private').digest('hex'), files: ['note.txt'] }
    },
    destroy: async () => {},
  }))
  const worker = workerServer(config, manager).listen(0, '127.0.0.1')
  await once(worker, 'listening')
  const address = worker.address()
  const url = 'http://127.0.0.1:' + (typeof address === 'object' && address?.port)
  const env = { DATABASE_URL: '', SMTP_HOST: '', TONDO_ORBIT_WORKERS: '[]' }
  let server = await startServer(env)
  let outcome: unknown
  let frameId: string
  const secret = randomBytes(32).toString('hex')
  const cli = createManagedHarnessWorker({
    provider: 'codex-cloud',
    token: secret,
    origin: server.base,
    runner: async (job, origin, _signal, progress) => {
      progress({ type: 'started' })
      progress({ type: 'commentary', text: 'Preparing workspace files' })
      const client = new McpClient({ name: 'managed-cli-test', version: '1' })
      try {
        expect(job.provider).toBe('codex-cloud')
        await client.connect(
          new StreamableHTTPClientTransport(new URL(origin + '/managed-harness/mcp/' + job.id), {
            requestInit: { headers: { Authorization: 'Bearer ' + job.token } },
          }),
        )
        const tools = (await client.listTools()).tools.map((t) => t.name)
        expect(tools).toContain('workspace_write')
        expect(tools).not.toContain('generate_image')
        const result = await client.callTool({ name: 'workspace_write', arguments: { path: 'proof.txt', text: 'ok' } })
        expect(result.isError).toBe(false)
        const edit = await client.callTool({
          name: 'set_frame_html',
          arguments: {
            frame_id: frameId,
            html: '<!doctype html><html><body><main><h1>Edited by Orbit</h1><p>Replacement content for the draft frame.</p></main></body></html>',
          },
        })
        expect(edit.isError, JSON.stringify(edit.content)).toBe(false)
        outcome = 'ok'
        return { success: true, text: 'Completed' }
      } catch (error) {
        outcome = error
        return { success: false, text: 'Test failed' }
      } finally {
        await client.close()
      }
    },
  }).app.listen(0, '127.0.0.1')
  await once(cli, 'listening')
  const cliAddress = cli.address()
  const cliUrl = 'http://127.0.0.1:' + (typeof cliAddress === 'object' && cliAddress?.port)
  try {
    const alice = await new Client(server).signUp('workspace-alice@example.test', 'Alice')
    const bob = await new Client(server).signUp('workspace-bob@example.test', 'Bob')
    const user = (await (await alice.get('/api/me')).json()).id
    const other = (await (await bob.get('/api/me')).json()).id
    const canvas = (await (await alice.post('/api/canvases', { name: 'Private' })).json()).id
    const scope = { user, team: '', canvas, thread: 'root' }
    const lease = manager.open(scope, false)
    await Promise.resolve()
    await manager.close(lease.id, lease.token)
    const moved = manager.open({ ...scope, team: 'old-team' }, false)
    await Promise.resolve()
    await manager.close(moved.id, moved.token)
    await server.stop({ keepData: true })
    server = await startServer(
      {
        ...env,
        TONDO_MANAGED_HARNESSES: JSON.stringify({ [user]: { provider: 'codex-cloud', url: cliUrl, token: secret } }),
        TONDO_ORBIT_WORKERS: JSON.stringify([{ id: config.name, token: config.token, users: [user, other], url }]),
      },
      server.dataDir,
    )
    const route = '/api/orbit/environments'
    const path = route + '/default/' + lease.id
    expect((await new Client(server).get(route)).status).toBe(401)
    const view = await (await alice.get(route)).json()
    expect(JSON.stringify(view)).not.toContain(config.token)
    expect(view.workers[0].status.environments).toMatchObject([{ id: lease.id, files: ['note.txt'] }])
    expect(view.workers[0].status.history.every((e: { environment: string }) => e.environment === lease.id)).toBe(true)
    const quotaPath = route + '/default/' + user + '/quota'
    const limits = { quota: { concurrency: 2, workspaces: 3 } }
    expect((await alice.put(quotaPath, limits)).status).toBe(403)
    const admin = await new Client(server).signUp('worker-admin@example.test', 'Admin')
    await server.sql(`update "user" set role = 'admin' where email = 'worker-admin@example.test'`)
    const drainPath = route + '/default/drain'
    expect((await alice.put(drainPath, { draining: true })).status).toBe(403)
    expect((await admin.put(drainPath, { draining: 'yes' })).status).toBe(400)
    expect((await admin.put(drainPath, { draining: true })).status).toBe(200)
    expect(() => manager.open(scope, false)).toThrow('draining')
    expect((await admin.put(drainPath, { draining: false })).status).toBe(200)
    expect((await admin.put(quotaPath, limits)).status).toBe(200)
    expect((await admin.put(route + '/default/outsider/quota', limits)).status).toBe(403)
    const account = route + '/default/' + other
    expect((await admin.post(route + '/default/outsider', { all: true, action: 'block' })).status).toBe(403)
    expect((await admin.post(account, { all: true, action: 'block' })).status).toBe(200)
    expect(() => manager.open({ ...scope, user: other }, false)).toThrow('disabled')
    expect((await admin.post(account, { all: true, action: 'allow' })).status).toBe(200)
    const overview = await (await admin.get(route + '?all=1')).json()
    expect(overview.workers[0].status.quotas).toEqual([{ user, ...limits.quota }])
    expect(overview.workers[0].status.environments[0].files).toEqual([])
    expect((await admin.get(path + '/download')).status).toBe(403)
    expect((await admin.put(quotaPath, { quota: null })).status).toBe(200)
    expect(await (await alice.get(path + '/download')).text()).toBe('private')
    expect((await alice.get(route + '/default/' + moved.id + '/download')).status).toBe(403)
    expect((await (await bob.get(route + '?all=1')).json()).workers[0].status.environments).toEqual([])
    expect((await bob.get(path + '/download')).status).toBe(403)
    expect((await bob.post(path, { all: true, action: 'block' })).status).toBe(403)
    expect((await bob.post(path, { all: true, action: 'delete' })).status).toBe(409)
    expect((await alice.post(path, { action: 'delete' })).status).toBe(200)
    expect(manager.exists(scope)).toBe(false)
    const original = '<!doctype html><html><body><h1>Original design</h1></body></html>'
    const board = '/api/canvases/' + canvas
    frameId = (await (await alice.post(board + '/frames', { name: 'Draft', html: original })).json()).id
    const submitted = await alice.post(board + '/cards', { title: 'Edit Draft and write proof.txt' })
    expect(submitted.ok).toBe(true)
    const card = await submitted.json()
    await until(() => outcome)
    expect(outcome).toBe('ok')
    expect(commands).toEqual(['proof.txt'])
    const diagnostics = '/api/orbit/diagnostics'
    expect((await alice.get(diagnostics)).status).toBe(403)
    const trace = await until(async () => {
      const res = await admin.get(diagnostics)
      const json = await res.json()
      return json.attempts.find(
        (attempt: { provider: string; events: { phase: string }[] }) =>
          attempt.provider === 'codex-cloud' && attempt.events.some((e) => e.phase === 'tool'),
      )
    })
    expect(JSON.stringify(trace)).not.toContain('proof.txt')
    expect(JSON.stringify(trace)).not.toContain('Preparing workspace files')
    expect(JSON.stringify(trace)).toContain('workspace_write')
    expect(manager.status().history.some((e) => e.attempt === trace.id)).toBe(true)
    expect(manager.status(user).history.every((e) => !e.attempt)).toBe(true)
    await until(() => manager.status(user).environments.every((e) => e.state === 'suspended'))
    expect(manager.status(user).environments.some((e) => e.team === '' && e.bytes === 7)).toBe(true)

    // Exercise the real MCP actor, durable task and version history across a server restart.
    const saved = await until(
      async () =>
        (
          await server.sql(
            `select orbit_activity, failed_at, failure_reason from tasks where id='${card.id}' and (ended_at is not null or failed_at is not null)`,
          )
        )[0],
    )
    // This runner exits without inspecting a screenshot. Its "Completed"
    // cannot override verification, or erase the write that already landed.
    expect(saved.failed_at).toBeTruthy()
    expect(saved.failure_reason).toContain('could not verify')
    const activity = saved.orbit_activity as OrbitActivity[]
    const reviews = activity.filter((event) => event.kind === 'changes')
    expect(reviews).toHaveLength(1)
    const review = reviews[0]!.review!
    expect(review.frames).toMatchObject([{ frameId, kind: 'changed', beforeId: expect.any(String) }])
    const change = review.frames[0]!
    await server.stop({ keepData: true })
    server = await startServer(env, server.dataDir)
    const afterRestart = await (await admin.get(diagnostics)).json()
    expect(afterRestart.attempts).toContainEqual(
      expect.objectContaining({
        id: trace.id,
        events: expect.arrayContaining([
          expect.objectContaining({ phase: 'failed' }),
          expect.objectContaining({
            phase: 'tool-start',
            tool: 'workspace_write',
            source: 'harness',
            arguments: { path: { chars: 9 }, text: { chars: 2 } },
          }),
        ]),
      }),
    )
    expect(JSON.stringify(afterRestart)).not.toContain('proof.txt')
    const restore = () =>
      alice.post(`/api/frames/${frameId}/versions/${change.beforeId}/restore`, {
        expectedUpdatedAt: change.updatedAt,
        orbitReviewId: review.id,
      })
    const restored = await restore()
    expect(restored.status).toBe(200)
    expect((await restored.json()).frame.html).toBe(original)
    expect((await restore()).status).toBe(409)
  } finally {
    cli.closeAllConnections()
    cli.close()
    worker.closeAllConnections()
    worker.close()
    await manager.shutdown()
    rmSync(data, { recursive: true, force: true })
    await server.stop()
  }
}, 120000)
