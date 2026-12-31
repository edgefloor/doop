import { readFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportReplay } from '../server/orbit/replayExport.ts'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Db } from '../server/db/index.ts'
import { orbitReplays } from '../server/db/schema.ts'
import { reloadEnv } from '../server/env.ts'
import { beginReplay, pruneReplays, readPart, replayRetention } from '../server/orbit/replayStore.ts'
import { recordBroadcast, replayFor, flushReplays } from '../server/orbit/replay.ts'
import { beginAttempt, recentAttempts } from '../server/orbit/diagnostics.ts'
import { runAgent, type Call } from '../packages/orbit/index.ts'

const rig = vi.hoisted(() => ({ db: undefined as unknown as Db }))
vi.mock('../server/db/index.ts', () => ({
  get db() {
    return rig.db
  },
}))
const pg = new PGlite()
beforeAll(async () => {
  rig.db = drizzle(pg) as unknown as Db
  await pg.exec("create table canvases(id text primary key); insert into canvases values ('c')")
  await pg.exec(readFileSync('server/db/migrations/0104_orbit_replays.sql', 'utf8'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  reloadEnv()
})
afterAll(() => pg.close())

const actor = { kind: 'agent' as const, name: 'Doop', color: '#123' }
const seed = () => ({
  provider: 'chatgpt',
  actor,
  canvas: { id: 'c', name: 'Private canvas', frames: [], createdAt: 0, updatedAt: 0 },
  presences: [],
  tasks: [
    { id: 'task', agentName: 'Doop', color: '#123', status: 'brief', startedAt: 1, orbitAttempt: 'steering-key' },
  ],
  feedback: [],
})

it('never takes a snapshot without an exact self-hosted account match and encryption', () => {
  const snapshot = vi.fn(seed)
  vi.stubEnv('TONDO_ORBIT_REPLAY_USER_ID', 'me')
  reloadEnv()
  beginReplay('a', '', snapshot)
  beginReplay('a', 'other', snapshot)
  vi.stubEnv('TONDO_HOSTED', 'true')
  reloadEnv()
  beginReplay('a', 'me', snapshot)
  vi.stubEnv('TONDO_HOSTED', 'false')
  vi.stubEnv('SECRETS_ENCRYPTION_KEYS', '')
  reloadEnv()
  beginReplay('a', 'me', snapshot)
  expect(snapshot).not.toHaveBeenCalled()
})

it('round trips streamed admissions, nested calls, outcomes and immutable room events outside diagnostics', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'orbit-export-'))
  const path = join(folder, 'run.json')
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  vi.stubEnv('TONDO_ORBIT_REPLAY_USER_ID', 'me')
  vi.stubEnv('SECRETS_ENCRYPTION_KEYS', 'k1:' + Buffer.alloc(32, 23).toString('base64'))
  reloadEnv()
  const trace = beginAttempt('chatgpt')
  const run = beginReplay(trace.id, 'me', seed)!
  const tool = { name: 'get_canvas', description: 'read', input_schema: { type: 'object' as const, properties: {} } }
  const calls: Call[] = ['a', 'b'].map((id) => ({
    type: 'tool_use',
    id,
    name: tool.name,
    input: { text: 'private input' },
  }))
  const script = 'await tools.create_frame({name:"private screen"})'
  const draft = run.observe('code_mode', 1)
  draft.push(script.slice(0, 8))
  draft.push(script.slice(8))
  draft.complete?.(script)
  draft.dispose()
  const nested = trace.tool(
    { ...calls[0]!, id: 'nested' },
    tool,
    'script',
    trace.script({ code: script }, new Set(['create_frame'])),
  )
  nested(false, false, { content: 'private result' })
  await runAgent({
    prompt: 'hello',
    tools: [tool],
    async model({ turn, onToolCall }) {
      if (turn > 1) return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }
      calls.forEach((c, i) => onToolCall(c, calls.slice(0, i + 1)))
      return { stop_reason: 'tool_use', content: calls }
    },
    beforeTools: run.admit,
    execute: async (call) => ({ content: call.id, is_error: call.id === 'b' }),
    onToolResult: (call, result) => run.event('result', { id: call.id, result }),
  })
  const presence = { ...actor, clientId: 'agent:Doop', status: 'first', activeFrameId: null }
  recordBroadcast('other', { type: 'presence:join', presence: { ...presence, status: 'other board' } })
  recordBroadcast('c', { type: 'presence:join', presence })
  presence.status = 'second'
  recordBroadcast('c', { type: 'presence:join', presence })
  recordBroadcast('c', { type: 'status', clientId: 'other', status: 'other agent' })
  await flushReplays()
  await expect(exportReplay(rig.db, trace.id, path)).rejects.toThrow('incomplete')
  expect(await exportReplay(rig.db, trace.id, path + '.part', true)).toBe(false)
  expect(JSON.parse(readFileSync(path + '.part', 'utf8')).at(-1).kind).toBe('incomplete')
  await run.close()
  expect(await exportReplay(rig.db, trace.id, path)).toBe(true)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  await expect(exportReplay(rig.db, trace.id, path)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(replayFor(trace.id)).toBeUndefined()
  const rows = await rig.db.select().from(orbitReplays).orderBy(orbitReplays.part)
  expect(rows.length).toBeGreaterThanOrEqual(3)
  expect(rows.every((row) => row.payload.startsWith('enc:v1:k1:'))).toBe(true)
  await expect(readPart({ ...rows[0]!, part: 42 })).rejects.toThrow()
  const events = (await Promise.all(rows.map(readPart))).flat()
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(events)
  expect(events.at(-1)?.kind).toBe('end')
  const of = (kind: string) => events.filter((e) => e.kind === kind).map((e) => e.data)
  expect(of('room').map((m) => m.presence.status)).toEqual(['first', 'second'])
  expect(
    of('delta')
      .map((d) => d.delta)
      .join(''),
  ).toEqual(script)
  expect(of('call')).toEqual(calls)
  expect(of('result')).toHaveLength(2)
  expect(of('result')[1].result.is_error).toBe(true)
  expect(of('execute')[0].input).toEqual(calls[0]!.input)
  expect(of('settled')[0].output.content).toBe('private result')
  expect(JSON.stringify(events)).not.toMatch(/steering-key|other board|other agent/)
  expect(JSON.stringify(recentAttempts())).not.toMatch(/private input|private screen|private result|steering-key/)
  await pruneReplays(Date.now() + replayRetention + 100)
  expect(await rig.db.select().from(orbitReplays)).toHaveLength(0)
})
