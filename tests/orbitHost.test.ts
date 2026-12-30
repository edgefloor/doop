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
      'printf "%s" "$ORBIT_TEST_SECRET" > file; printf ready >> file; node -e "console.log(\'heading\'+\'x\'.repeat(25000)+\'footer\')"',
      5000,
      false,
      signal,
    )
    expect(run.exitCode).toBe(0)
    expect(run.output).toMatch(/^heading.*\n.*characters omitted.*\n.*footer\n$/)
    expect(run.output.length).toBeLessThan(16100)
    const unicode = await first.exec("node -e \"console.log('x' + '🪴'.repeat(10000))\"", 5000, false, signal)
    expect(unicode.output).toContain('characters omitted')
    expect(Buffer.from(unicode.output).toString()).toBe(unicode.output)
    await first.close()
    await next.enter(signal)
    expect((await next.read('file', 100)).toString()).toBe('ready')
    await expect(next.read('file', 2)).rejects.toThrow('regular file')
    await expect(next.write('../out', 'bad')).rejects.toThrow('relative')
    await symlink('file', join(next.directory, 'link'))
    await expect(next.write('link', 'bad')).rejects.toThrow()
  },
)

unix(
  'lets independent canvases work concurrently and cancels only the target process group',
  async ({ onTestFinished }) => {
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
    cancel.abort()
    await expect(b.enter(cancel.signal)).rejects.toThrow()
    const other = new AbortController().signal
    await b.enter(other)
    await Promise.all([a.write('name', 'a'), b.write('name', 'b')])
    const input = await a.exec('read answer; echo "got $answer"; exit 7', 0, true, signal)
    expect(await a.poll(input.id, 2000, 'yes\n')).toMatchObject({ running: false, output: 'got yes\n', exitCode: 7 })
    const process = await a.exec('sleep 60', 0, false, signal)
    expect(await a.poll(process.id, 1000, undefined, false, true)).toMatchObject({ running: false, signal: 'SIGTERM' })
    const live = await a.exec('sleep 60 & wait', 0, false, signal)
    expect(await b.exec('cat name', 2000, false, other)).toMatchObject({ output: 'b', exitCode: 0 })
    const background = await b.exec('echo ready; read line; echo "$line"', 100, true, other)
    controller.abort()
    expect((await a.poll(live.id, 1000)).running).toBe(false)
    await a.close()
    let received = background.output
    await vi.waitFor(async () => {
      received += (await b.poll(background.id, 0)).output
      expect(received).toBe('ready\n')
    })
    expect(await b.poll(background.id, 1000, 'next\n')).toMatchObject({ running: false, output: 'next\n' })
    expect(b.directory).not.toBe(a.directory)
  },
)

unix(
  'bounds live commands across workspaces and releases capacity before a session ends',
  async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orbit-limit-'))
    const a = HostWorkspace.forThread(dir, ['first'], null)
    const b = HostWorkspace.forThread(dir, ['second'], null)
    const signal = new AbortController().signal
    onTestFinished(async () => {
      await Promise.all([a.close(), b.close()])
      await rm(dir, { recursive: true, force: true })
    })
    await Promise.all([a.enter(signal), b.enter(signal)])
    const commands = await Promise.all(Array.from({ length: 8 }, () => a.exec('sleep 60', 0, false, signal)))
    await expect(b.exec('echo blocked', 0, false, signal)).rejects.toThrow('8 host commands')
    await a.poll(commands[0]!.id, 1000, undefined, false, true)
    expect(await b.exec('echo ready', 2000, false, signal)).toMatchObject({ output: 'ready\n' })
  },
)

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
