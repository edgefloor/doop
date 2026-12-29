import { PARALLEL_READS, restartableRead } from '../server/resident/toolReads.ts'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, afterEach, vi } from 'vitest'
import { HostWorkspace } from '../server/orbit/hostWorkspace.ts'
import { markInteractive, hostThread, runOnHost, stopHostRuns } from '../server/orbit/hostAccess.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'

afterEach(() => unstubAllEnvs())

it('allows recovery across interrupted reads without parallelizing renders or replaying effects', () => {
  expect(PARALLEL_READS.has('screenshot_frame')).toBe(false)
  expect(
    [...PARALLEL_READS, 'get_canvas', 'screenshot_frame', 'workspace_read', 'workspace_image'].every(restartableRead),
  ).toBe(true)
  expect(
    [
      'workspace_exec',
      'workspace_process',
      'workspace_browser',
      'workspace_get_frame',
      'edit_frame_html',
      'generate_image',
      'code_mode',
      'report_issue',
      'unknown',
    ].some(restartableRead),
  ).toBe(false)
})

it('only grants interactive owner submissions and same-owner replies on the self-host', () => {
  const task = {
    id: 'a',
    queuedByUserId: 'owner',
    agentName: 'Orbit',
    status: 'test',
    color: '#123',
    startedAt: 1,
    endedAt: 2,
  }
  const feedback = {
    id: 'b',
    taskId: 'a',
    fromUserId: 'owner',
    from: 'Owner',
    agentName: 'Orbit',
    canvasId: 'c',
    text: 'change',
    at: 10,
  }
  const thread = {
    canvasId: 'c',
    requesterId: 'owner',
    agent: 'Orbit',
    provider: 'test',
    commentCount: 0,
    cards: [task],
    claimed: [],
    tasks: [task],
  }
  const card = () => hostThread(thread)
  const reply = (root: typeof task & { queuedBy?: string } = task) =>
    hostThread({ ...thread, cards: [], claimed: [feedback], tasks: [root] })
  markInteractive(task, 'owner')
  expect(card()).toBeUndefined()
  stubEnv('TONDO_ORBIT_HOST_USER_ID', 'owner')
  expect(card()).toBeUndefined()
  markInteractive(task, 'owner')
  expect(card()).toBe('a')
  expect(hostThread({ ...thread, commentCount: 1 })).toBeUndefined()
  expect(hostThread({ ...thread, agent: 'Different' })).toBeUndefined()
  expect(hostThread({ ...thread, cards: [{ ...task }] })).toBeUndefined()
  expect(reply()).toBeUndefined()
  markInteractive(feedback, 'owner')
  expect(reply()).toBe('a')
  expect(reply({ ...task, queuedBy: 'Automation · Nightly' })).toBeUndefined()
  expect(reply({ ...task, queuedByUserId: 'different' })).toBeUndefined()
  markInteractive(task, 'different')
  expect(card()).toBeUndefined()
  stubEnv('TONDO_HOSTED', 'true')
  expect(reply()).toBeUndefined()
})

const unix = it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)

unix(
  'preserves working files, bounds output, and keeps application secrets out of the child environment',
  async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orbit-'))
    const signal = new AbortController().signal
    const open = () => HostWorkspace.forThread(dir, ['a'], null)
    const first = open(),
      next = open()
    onTestFinished(async () => {
      await first.close()
      await next.close()
      await rm(dir, { recursive: true, force: true })
    })
    vi.stubEnv('ORBIT_TEST_SECRET', 'private')
    await first.enter(signal)
    const run = await first.exec(
      'printf "%s" "$ORBIT_TEST_SECRET" > file; printf ready >> file; node -e "console.log(\'x\'.repeat(25000))"',
      5000,
      false,
      signal,
    )
    expect(run.exitCode).toBe(0)
    expect(run.output).toHaveLength(16000)
    await first.close()
    await next.enter(signal)
    expect((await next.read('file', 100)).toString()).toBe('ready')
    await expect(next.read('file', 2)).rejects.toThrow('regular file')
    await expect(next.write('../out', 'bad')).rejects.toThrow('relative')
    await symlink('file', join(next.directory, 'link'))
    await expect(next.write('link', 'bad')).rejects.toThrow()
  },
)

unix('supports stdin, progress, exit status, stop and a cancelable cross-canvas queue', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'orbit-'))
  const controller = new AbortController()
  const { signal } = controller
  const a = HostWorkspace.forThread(dir, ['a'], null),
    b = HostWorkspace.forThread(dir, ['b'], null)
  onTestFinished(async () => {
    await a.close()
    await b.close()
    await rm(dir, { recursive: true, force: true })
  })
  await a.enter(signal)
  const cancel = new AbortController()
  const queued = b.enter(cancel.signal)
  cancel.abort()
  await expect(queued).rejects.toThrow()
  const input = await a.exec('read answer; echo "got $answer"; exit 7', 0, true, signal)
  expect(await a.poll(input.id, 2000, 'yes\n')).toMatchObject({ running: false, output: 'got yes\n', exitCode: 7 })
  const process = await a.exec('sleep 60', 0, false, signal)
  expect(await a.poll(process.id, 1000, undefined, false, true)).toMatchObject({ running: false, signal: 'SIGTERM' })
  const live = await a.exec('sleep 60 & wait', 0, false, signal)
  const waiting = b.enter(new AbortController().signal)
  controller.abort()
  expect((await a.poll(live.id, 1000)).running).toBe(false)
  await a.close()
  await waiting
  expect(b.directory).not.toBe(a.directory)
})

unix('drains live process groups before shutdown and refuses new host work', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'orbit-drain-'))
  const controller = new AbortController()
  const w = HostWorkspace.forThread(dir, ['shutdown'], null)
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  let ready!: () => void
  const started = new Promise<void>((resolve) => (ready = resolve))
  const task = runOnHost(controller, async () => {
    try {
      await w.enter(controller.signal)
      const pending = await w.exec('sleep 60 & wait', 0, false, controller.signal)
      ready()
      return await w.poll(pending.id, 5000)
    } finally {
      await w.close()
    }
  })
  await started
  await stopHostRuns()
  expect(w.active).toBe(false)
  expect(await task).toMatchObject({ running: false, signal: 'SIGTERM' })
  await expect(runOnHost(new AbortController(), async () => 1)).rejects.toThrow('shutting down')
})
