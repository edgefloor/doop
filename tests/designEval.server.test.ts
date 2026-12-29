import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { mcp, readCanvas, seedCanvas } from '../scripts/agent-eval/canvas.ts'
import { DESIGN_TASKS, designEvidence } from '../scripts/agent-eval/design.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { Client, sharedServer } from './harness.ts'

it.skipIf(!findBrowserPath())(
  'captures design evaluation evidence through MCP without using a model',
  async ({ onTestFinished }) => {
    const server = await sharedServer()
    onTestFinished(() => server.stop())
    const dir = mkdtempSync(path.join(tmpdir(), 'tondo-eval-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const owner = new Client(server)
    await owner.signUp('review@test.dev', 'Reviewer')
    const { secret } = await (await owner.post('/api/agent-keys', { name: 'Design evaluation' })).json()
    const base = `http://127.0.0.1:${server.port}`
    const signal = AbortSignal.timeout(55_000)
    const id = await seedCanvas(base, secret, 'Design comparison', signal, true)
    const before = await readCanvas(base, secret, id, signal)
    expect(before.frames).toHaveLength(0)
    for (const name of ['One', 'Two']) {
      await mcp(
        base,
        secret,
        'create_frame',
        {
          canvas_id: id,
          agent_name: 'Fixture',
          name,
          width: 1080,
          height: 1350,
          html: '<!doctype html><body style="margin:0;background:#334"><h1 style="color:white">Example</h1></body>',
        },
        signal,
      )
    }
    const after = await readCanvas(base, secret, id, signal)
    const phone = DESIGN_TASKS.find((t) => t.id === 'phone')!
    const noLook = async () => []
    expect(await phone.check(before, before, noLook)).toContain('Expected 2')
    expect(await phone.check(before, after, noLook)).toBeUndefined()
    const create = { tool: 'create_frame', args: {}, writtenOut: false }
    const check = { tool: 'screenshot_frame', args: { frame_id: after.frames[0]!.id }, writtenOut: false }
    const calls = [
      { ...create, error: 'rejected' },
      { ...check, args: { frame_id: 'reference' } },
      { ...check, error: 'renderer unavailable' },
      create,
      check,
      create,
      check,
    ]
    const result = await designEvidence(base, secret, after, calls, dir, signal)
    expect(result).toMatchObject({
      broken: false,
      metrics: { captured: 2, checked: 1, createsBeforeFirstScreenshot: 1 },
    })
    expect(readFileSync(path.join(dir, 'review.json'), 'utf8')).toContain('nearly identical')
    expect(await sharp(path.join(dir, 'frame-2.jpg')).metadata()).toMatchObject({ width: 1080, height: 1350 })
  },
  60_000,
)
