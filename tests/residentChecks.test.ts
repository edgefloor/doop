import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import type { AgentTask, ElementComment, TaskFeedback } from '../shared/types.ts'
import type { LocalHarnessRequest } from '../server/localAgentRuns.ts'
import type { LocalAgentResult } from '../shared/localAgent.ts'
import type { AgentTurnRequest } from '../server/agentModel.ts'

/* What a resident run has to look at before it may finish (server/changeChecks.ts), on the
   API path and on the Claude Plan's desktop harness, which learns it from tool results. */
const mocks = vi.hoisted(() => ({ pickRunner: vi.fn() }))

/* access reads from the server's memory: there is no database here */
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/agentFeedback.ts', () => ({ recordAgentFeedback: async () => ({ ok: true, id: 'report' }) }))
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  refreshAssetRefs: () => {},
  saveCanvas: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveFrameVersion: () => {},
  deleteFrame: () => {},
  saveComponent: () => {},
  deleteComponent: () => {},
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
}))
vi.mock('../server/taskRunner.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/taskRunner.ts')>()),
  pickRunner: mocks.pickRunner,
}))

const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')
const resident = await import('../server/resident.ts')
const screenshot = await import('../server/screenshot.ts')
const website = await import('../server/website.ts')
const { WebsiteCaptureUnavailableError } = await import('../server/websiteAccess.ts')
const propagation = await import('../server/propagation.ts')
const { stillToCheck } = await import('../server/changeChecks.ts')
const { instancesIn } = await import('../server/componentActions.ts')
const { DEFAULT_ROLE_ID, roleName } = await import('../shared/agents.ts')

type RunState = Parameters<typeof resident.execTool>[3]

const OWNER = 'ann'
const STILL_TO_CHECK = 'Still to check before you finish'
const ALL_CHECKED = 'All required screenshots are captured'
const REMINDER = 'You have not visually verified'
const actor = () => actions.resolveActor({ name: roleName(DEFAULT_ROLE_ID), kind: 'agent' })
const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`

const runState = (vision = true) => resident.newRunState({ vision })

let calls = 0
const call = (name: string, input: Record<string, unknown>): Anthropic.ToolUseBlockParam => ({
  type: 'tool_use',
  id: `t${++calls}`,
  name,
  input,
})

function text(result: Anthropic.ToolResultBlockParam): string {
  const content = result.content
  if (typeof content === 'string') return content
  return (content ?? []).map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n')
}

let canvasId: string
let mainFrameId: string
let poolId: string
let bookedId: string
let notesId: string
let hoursId: string

/** One tool call of a run, its result as text, failing the test on a tool error. */
async function exec(state: RunState, name: string, input: Record<string, unknown>, onCanvas = canvasId) {
  const result = await resident.execTool(call(name, input), onCanvas, actor(), state)
  expect(result.is_error, text(result)).toBeUndefined()
  return text(result)
}
const pending = (state: RunState) => resident.uncheckedChanges(state, canvasId)
const squareCorners = () =>
  call('update_component', { component: 'Button', css: '.btn { border-radius: 0; background: #111; color: #fff }' })
const shot = (frameId: string) => call('screenshot_frame', { frame_id: frameId })
const editNotes = () => call('edit_frame_html', { frame_id: notesId, old_str: 'Lanes', new_str: 'Pools' })
const buttonOwed = [expect.objectContaining({ component: expect.objectContaining({ name: 'Button' }) })]

/* A Button component on two screens, as in the playtest, and two plain frames. */
beforeEach(async () => {
  actions.wire(
    () => {},
    () => {},
  )
  mocks.pickRunner.mockReset()
  vi.spyOn(screenshot, 'renderFrame').mockResolvedValue(Buffer.from('image'))
  canvasId = store.createCanvas('checks', OWNER).id
  const created = await exec(runState(), 'create_component', {
    name: 'Button',
    html: '<a class="btn"><span data-tondo-prop="label">Book</span></a>',
    css: '.btn { border-radius: 999px; background: #111; color: #fff }',
  })
  mainFrameId = JSON.parse(created.split('\n')[0]!).main_frame_id
  const screen = (name: string, body: string) =>
    actions.createFrame(canvasId, { name, width: 390, height: 844, html: page(body), x: 0, y: 0 }, actor())!.id
  poolId = screen('Pool – pick a slot', '<tondo-use component="Button" label="Book"></tondo-use>')
  bookedId = screen(
    'Booked',
    '<tondo-use component="Button" label="Add"></tondo-use><tondo-use component="Button"></tondo-use>',
  )
  notesId = screen('Notes', '<h1>Lanes</h1>')
  hoursId = screen('Hours', '<p>Open late</p>')
  await propagation.whenIdle()
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('loads markup references on demand without treating a guide read as an edit', async () => {
  const state = resident.newRunState({ vision: true, noChange: {} })
  expect(await exec(state, 'get_markup_guide', { topic: 'components' })).toContain('<tondo-use')
  expect(await exec(state, 'get_markup_guide', { topic: 'prototypes' })).toContain('data-tondo-on')
  expect(state.noChange).toEqual({})
  expect(
    (await resident.execTool(call('get_markup_guide', { topic: 'unknown' }), canvasId, actor(), state)).is_error,
  ).toBe(true)
})

it('leaves verification pending without prescribing when to inspect a series', async () => {
  const state = resident.newRunState({ vision: true, designProofs: new Map() })
  const create = (s: RunState, name: string) =>
    exec(s, 'create_frame', {
      name,
      width: 390,
      height: 844,
      html: page('<main><h1>Review the delivery address</h1></main>'),
    })
  const first = await create(state, 'Address')
  expect(first).not.toContain('first complete design')
  expect(await create(state, 'Confirmation')).not.toContain('first complete design')
  expect(pending(state)).toHaveLength(2)
  expect(await create(runState(false), 'Receipt')).not.toContain('first complete design')
  expect(screenshot.renderFrame).not.toHaveBeenCalled()
})

it('checks the capture delay before rendering a frame for the agent', async () => {
  const state = runState()
  const invalid = await resident.execTool(
    call('screenshot_frame', { frame_id: notesId, delay_ms: -1 }),
    canvasId,
    actor(),
    state,
  )
  expect(invalid.is_error).toBe(true)
  expect(screenshot.renderFrame).not.toHaveBeenCalled()
  await exec(state, 'screenshot_frame', { frame_id: notesId, delay_ms: 1500 })
  expect(screenshot.renderFrame).toHaveBeenCalledWith(
    expect.objectContaining({ id: notesId }),
    1,
    expect.objectContaining({ delayMs: 1500 }),
  )
})

it('supports a high resolution inspection and labels each render for the model', async () => {
  const state = runState()
  const result = await exec(state, 'screenshot_frame', { frame_id: notesId, scale: 2 })
  expect(screenshot.renderFrame).toHaveBeenCalledWith(expect.objectContaining({ id: notesId }), 2, expect.anything())
  expect(result).toContain(notesId)
  expect(result).toContain('2×')
})

it('returns usable frame IDs to scripts, with separate review notices and no extra canvas grants', async () => {
  const { bindCanvasTools } = await import('../server/resident/execTool.ts')
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { runCode } = await import('../packages/orbit/src/code.ts')
  const touch = vi.fn()
  actions.wire(() => {}, touch)
  const tools = resident.RESIDENT_TOOLS.filter((t) =>
    ['create_frame', 'edit_frame_html', 'screenshot_frame'].includes(t.name),
  )
  const state = runState()
  const execute = bindCanvasTools({
    tools,
    canvasId,
    actor: actor(),
    runState: state,
    allowed: async () => true,
    canceled: () => false,
  })
  const mode = toolRegistry({ runTools: tools, execute, runState: state, canvasId }, undefined, true).codeMode!
  const code = `
    const {id} = await tools.create_frame({name:'Script', width:400, height:300, html:${JSON.stringify(page('<main>First draft from script</main>'))}})
    await tools.edit_frame_html({frame_id:id, old_str:'First draft', new_str:'Revision'})
    return id
  `
  const { output } = await runCode(mode, { code }, {}, new AbortController().signal)
  if (typeof output.content !== 'string') throw Error('Expected text')
  expect(output.is_error, output.content).toBeFalsy()
  const { result, notices } = JSON.parse(output.content)
  expect(notices).toContain(STILL_TO_CHECK)
  expect(store.getFrame(result)?.html).toContain('Revision from script')
  const steps = touch.mock.calls.filter((args) => args[3]).map((args) => args.slice(2, 4))
  expect(steps).toContainEqual([undefined, 'Creating a screen…'])
  expect(steps).toContainEqual([result, 'Editing “Script”…'])
  expect(state.verifiedFrames.has(result)).toBe(false)
  expect(mode.tools.map((t) => t.name)).toEqual(tools.map((t) => t.name))
  expect(await exec(state, 'screenshot_frame', { frame_id: result })).toContain(ALL_CHECKED)
})

it('retains named and searched tools after compaction and filters them against the current grant', async () => {
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const runTools = resident.RESIDENT_TOOLS.filter((t) =>
    [
      'get_tokens',
      'screenshot_frame',
      'set_frame_approval',
      'finish_without_changes',
      'generate_image',
      'import_webpage',
    ].includes(t.name),
  )
  const execute = vi.fn()
  const state = runState()
  const registry = toolRegistry({ canvasId, runState: state, runTools, execute }, undefined, true, true)
  const signal = new AbortController().signal
  const names = () => registry.visible!(registry.tools).map((t) => t.name)
  const first = names()
  expect(first).toContain('discover_tools')
  expect(first).not.toContain('get_tokens')
  const script = registry.codeMode!
  expect(script.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_tokens', 'screenshot_frame']))
  for (const name of [
    'set_frame_approval',
    'finish_without_changes',
    'generate_image',
    'import_webpage',
    'workspace_exec',
    'discover_tools',
  ]) {
    await expect(script.begin().execute(name, {}, signal)).rejects.toThrow('unavailable')
  }
  expect(execute).not.toHaveBeenCalled()
  const request = call('discover_tools', {
    names: ['set_frame_approval', 'get_tokens', 'workspace_exec'],
    query: 'screenshot',
  })
  const result = await registry.execute(request, signal)
  expect(result.is_error).toBeFalsy()
  const active = names()
  expect(active).toContain('set_frame_approval')
  expect(active).not.toContain('get_tokens')
  expect(active).not.toContain('screenshot_frame')
  expect(active).not.toContain('workspace_exec')
  expect(names()).toEqual(active)
  const { checkpoint, restoreCheckpoint } = await import('../server/resident/checkpoint.ts')
  const saved = checkpoint('scope', { messages: [] }, state, 0, 1, false)
  const next = runState()
  restoreCheckpoint(JSON.stringify(saved), 'scope', next, 'ready')
  const resumed = toolRegistry(
    { canvasId, runState: next, runTools: runTools.filter((t) => t.name !== 'get_tokens'), execute },
    undefined,
    true,
    true,
  )
  const visible = resumed.visible!(resumed.tools).map((t) => t.name)
  expect(visible).toContain('set_frame_approval')
  expect(visible).not.toContain('screenshot_frame')
  expect(visible).not.toContain('get_tokens')
  const denied = await registry.execute(call('discover_tools', { names: ['workspace_exec'] }), signal)
  expect(denied.is_error).toBe(true)
  expect(JSON.stringify(registry.tools)).not.toContain('workspace_exec')
  const disabled = toolRegistry({ canvasId, runState: runState(), runTools, execute }, undefined, false, true)
  expect(disabled.codeMode).toBeUndefined()
  expect(disabled.visible!(disabled.tools).map((t) => t.name)).toContain('screenshot_frame')
  expect(disabled.tools.map((t) => t.name)).toContain('discover_tools')
})

it('preserves edits and requires a fresh capture after a failed program, overflow or subsequent edit', async () => {
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { runAgent } = await import('../packages/orbit/index.ts')
  const { bindCanvasTools } = await import('../server/resident/execTool.ts')
  const state = runState()
  const tools = resident.RESIDENT_TOOLS.filter((t) => ['edit_frame_html', 'screenshot_frame'].includes(t.name))
  const execute = bindCanvasTools({
    canvasId,
    tools,
    actor: actor(),
    runState: state,
    allowed: async () => true,
    canceled: () => false,
  })
  const registry = toolRegistry({ canvasId, runTools: tools, runState: state, execute }, undefined, true, true)
  const run = async (code: string) => {
    const result = await runAgent<Anthropic.ToolResultBlockParam['content']>({
      ...registry,
      prompt: 'edit',
      maxTurns: 1,
      model: async () => ({ stop_reason: 'tool_use', content: [call('code_mode', { code })] }),
    })
    const reply = result.history.messages.at(-1)!
    if (reply.role !== 'user' || !Array.isArray(reply.content)) throw Error('Missing reply')
    return reply.content[0]!
  }
  const capture = `await tools.screenshot_frame({frame_id:"${notesId}",delay_ms:0});`
  const edit = `await tools.edit_frame_html({frame_id:"${notesId}",old_str:"Lanes",new_str:"Pools"});`
  expect((await run(edit + capture + 'throw Error("late error")')).is_error).toBe(true)
  expect(store.getFrame(notesId)?.html).toContain('Pools')
  expect(pending(state)).toHaveLength(1)
  vi.mocked(screenshot.renderFrame).mockResolvedValueOnce(Buffer.alloc(7 * 1024 * 1024))
  const excess = await run('try{' + capture + '}catch(e){return String(e)}')
  expect(excess.content).toContain('Image limit')
  expect(excess.content).not.toContain(ALL_CHECKED)
  expect(pending(state)).toHaveLength(1)
  const stale = await run(capture + edit.replace('Pools', 'Water').replace('Lanes', 'Pools'))
  expect(stale.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'image' })]))
  expect(pending(state)).toHaveLength(1)
  const verified = await run(capture)
  expect(pending(state)).toHaveLength(0)
  expect(verified.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'image' })]))
  expect((await run("return 'next'")).content).toBe('"next"')
})

it('does not count a render when the frame advances during capture', async () => {
  const state = runState()
  await exec(state, 'edit_frame_html', { frame_id: notesId, old_str: 'Lanes', new_str: 'Pools' })
  vi.mocked(screenshot.renderFrame).mockImplementationOnce(async () => {
    store.getFrame(notesId)!.updatedAt++
    return Buffer.from('old capture')
  })
  const stale = await resident.execTool(shot(notesId), canvasId, actor(), state)
  expect(stale.is_error).toBe(true)
  expect(text(stale)).toContain('changed during capture')
  expect(state.verifiedFrames.has(notesId)).toBe(false)
  expect(await exec(state, 'screenshot_frame', { frame_id: notesId })).toContain(ALL_CHECKED)
})

it('lets the resident request a fresh screenshot without finishing animations', async () => {
  const state = runState()
  await exec(state, 'screenshot_frame', { frame_id: bookedId })
  await exec(state, 'screenshot_frame', { frame_id: bookedId, finish_animations: false })
  expect(vi.mocked(screenshot.renderFrame).mock.calls.map(([, , opts]) => opts?.finishAnimations)).toEqual([
    true,
    false,
  ])
})

it('reads agent instance IDs and one binding, refusing a mixed property edit without detaching', async () => {
  const state = runState()
  const read = async (inspect_instances: object) =>
    JSON.parse((await exec(state, 'get_frame_html', { frame_id: bookedId, inspect_instances })).split('\n')[0]!)
  const { instances } = await read({})
  expect(instances).toHaveLength(2)
  const instance_id = instances[1].instance_id
  expect(instance_id).not.toBe(instances[0].instance_id)
  const { binding } = await read({ instance_id, property: 'label' })
  expect(binding).toMatchObject({ instance_id, assignment: null, value: 'Book' })
  const mixed = call('update_instances', {
    frame_id: bookedId,
    instances: [{ instance_id, detach: true, property_edit: { binding, next: 'New' } }],
  })
  const result = await resident.execTool(mixed, canvasId, actor(), state)
  expect(result.is_error).toBe(true)
  expect(text(result)).toContain('alone')
  expect((await read({})).instances).toEqual(instances)
})

it('distinguishes component markers from text and URLs when inspecting a property', async () => {
  const { inspectFrameInstances } = await import('../server/agentPropertyEdits.ts')
  const frame = store.getFrame(bookedId)!
  const instance_id = instancesIn(frame)[0]!.instance_id
  const inspect = (html: string) => inspectFrameInstances({ ...frame, html }, { instance_id, property: 'label' })
  for (const marker of ['data-tondo-component', 'data-tondo-overrides', 'data-tondo-lost-use']) {
    const value = 'Try ' + marker + '=here'
    const label = frame.html.replace('>Add<', '>' + value + '<').replace('&quot;Add&quot;', '&quot;' + value + '&quot;')
    expect(label).not.toBe(frame.html)
    expect(inspect(label)).toMatchObject({ binding: { instance_id, value } })
    expect(inspect(frame.html + '<a href="/?' + marker + '=foo">Demo</a>')).toMatchObject({
      binding: { instance_id },
    })
    expect(inspect(frame.html + '<template>' + value + '</template>')).toMatchObject({ binding: { instance_id } })
  }
  for (const marker of ['data-tondo-overrides', 'data-tondo-lost-use']) {
    const real = '<p ' + marker + ' = "real">Example</p>'
    expect(inspect(frame.html + real).error).toBeTruthy()
    expect(inspect(frame.html + '<template><template>' + real + '</template></template>').error).toBeTruthy()
  }
  const inert = frame.html + '<template><p data-tondo-instance="other" data-tondo-id="abc123"></p></template>'
  expect(inspect(inert).error).toBeTruthy()
  expect(inspectFrameInstances({ ...frame, html: inert }, {})).toEqual(inspectFrameInstances(frame, {}))
})

it('allows property inspection beside a main but refuses a placement inside it', async () => {
  const { inspectFrameInstances } = await import('../server/agentPropertyEdits.ts')
  const frame = store.getFrame(bookedId)!
  const { instance_id, component_id } = instancesIn(frame)[0]!
  const inspect = (html: string) => inspectFrameInstances({ ...frame, html }, { instance_id, property: 'label' })
  const main = `<section data-tondo-component="${component_id}">Book</section>`
  for (const sibling of [main, '<template><template>' + main + '</template></template>']) {
    expect(inspect(frame.html.replace('</body>', sibling + '</body>'))).toMatchObject({
      binding: { instance_id, value: 'Add' },
    })
  }
  const inside = frame.html
    .replace('<body>', '<body><section data-tondo-component="owner">')
    .replace('</body>', '</section></body>')
  expect(inspect(inside)).toMatchObject({ error: 'Edit this placement through its main.' })
})

it('requires one screenshot on the first acknowledged retry, even after a lost reply', async () => {
  const writes = await import('../server/canvasWrites.ts')
  const save = vi
    .spyOn(writes, 'runPropertyWrite')
    .mockResolvedValueOnce({ kind: 'pending' })
    .mockResolvedValue({ kind: 'repeated', changed: true, version: 2 })
  const state = resident.newRunState({ requesterId: OWNER, vision: true })
  const instance_id = instancesIn(store.getFrame(poolId)!)[0]!.instance_id
  const inspected = await exec(state, 'get_frame_html', {
    frame_id: poolId,
    inspect_instances: { instance_id, property: 'label' },
  })
  const { binding } = JSON.parse(inspected.split('\n')[0]!)
  const input = { frame_id: poolId, instances: [{ instance_id, property_edit: { binding, next: 'New' } }] }
  const first = await resident.execTool(call('update_instances', input), canvasId, actor(), state)
  expect(first.is_error).toBe(true)
  expect(text(first)).toContain('Save pending')
  expect(state.frameWrites).toBe(0)
  await exec(state, 'update_instances', input)
  expect(pending(state)).toEqual([expect.objectContaining({ frameIds: [poolId] })])
  await resident.execTool(shot(poolId), canvasId, actor(), state)
  await exec(state, 'update_instances', input)
  expect(pending(state)).toEqual([])
  expect(state.frameWrites).toBe(1)
  expect(save).toHaveBeenCalledTimes(3)
  expect(save.mock.calls[0]![3]).toBe(OWNER)
})

describe('what a run still has to check', () => {
  it('checks a component change with one look at any frame showing it', async () => {
    const state = runState()
    /* the result says what is left, so an agent with no reminder turn knows */
    const updated = await exec(state, 'update_component', squareCorners().input as Record<string, unknown>)
    expect(updated).toContain(STILL_TO_CHECK)
    expect(updated).toContain('component Button')
    /* the main and the other screen only follow the component: they were not edited */
    expect(await exec(state, 'screenshot_frame', { frame_id: bookedId })).toContain(ALL_CHECKED)
    expect(pending(state)).toEqual([])
    expect(resident.deliveredWork(state)).toBe(true)
  })

  it("counts the component's own preview as a look", async () => {
    const state = runState()
    await resident.execTool(squareCorners(), canvasId, actor(), state)
    await exec(state, 'screenshot_component', { component: 'Button' })
    expect(pending(state)).toEqual([])
  })

  it('asks for a new look after a later change, which a deletion does not excuse', async () => {
    const state = runState()
    await resident.execTool(squareCorners(), canvasId, actor(), state)
    await resident.execTool(shot(poolId), canvasId, actor(), state)
    expect(
      await exec(state, 'update_component', { component: 'Button', css: '.btn { border-radius: 4px }' }),
    ).toContain(STILL_TO_CHECK)
    /* the deletion keeps the look that change gave */
    await exec(state, 'delete_component', { component: 'Button' })
    expect(pending(state)).toEqual(buttonOwed)
  })

  it('still asks for a look at a frame the run wrote itself', async () => {
    const state = runState()
    await resident.execTool(squareCorners(), canvasId, actor(), state)
    const instanceId = instancesIn(store.getFrame(poolId)!)[0]?.instance_id
    expect(instanceId).toBeDefined()
    await exec(state, 'update_instances', { frame_id: poolId, instances: [{ instance_id: instanceId, props: {} }] })
    /* the main shows the component change, not the screen that was written */
    await resident.execTool(shot(mainFrameId), canvasId, actor(), state)
    expect(pending(state)).toEqual([expect.objectContaining({ frameIds: [poolId] })])
  })

  it('does not count a look at a frame that no longer uses the component', async () => {
    const state = runState()
    await resident.execTool(squareCorners(), canvasId, actor(), state)
    await exec(state, 'set_frame_html', {
      frame_id: poolId,
      html: page('<h1>No slots today</h1><p>Come back tomorrow.</p>'),
    })
    await resident.execTool(shot(poolId), canvasId, actor(), state)
    expect(pending(state)).toEqual(buttonOwed)
  })

  it('lets go of a frame deleted later in the run', async () => {
    const state = runState()
    await resident.execTool(editNotes(), canvasId, actor(), state)
    expect(pending(state)).toHaveLength(1)
    actions.deleteFrame(notesId, actor())
    expect(pending(state)).toEqual([])
  })

  it('takes a deletion as work with nothing to look at, and a repeated import as no work', async () => {
    const deleted = runState()
    await exec(deleted, 'delete_component', { component: 'Button' })
    expect([resident.deliveredWork(deleted), pending(deleted)]).toEqual([true, []])

    const source = store.createCanvas('kit', OWNER).id
    await exec(runState(), 'create_component', { name: 'Badge', html: '<span>New</span>' }, source)
    const imported = async () => {
      const state = { ...runState(), requesterId: OWNER }
      await exec(state, 'import_component', { source_canvas_id: source, component: 'Badge' })
      return resident.deliveredWork(state)
    }
    expect(await imported()).toBe(true)
    expect(await imported()).toBe(false)
  })

  it('says nothing about checks to a model that cannot see, or after a call that changed nothing', async () => {
    const blind = await resident.execTool(squareCorners(), canvasId, actor(), runState(false))
    expect(text(blind)).not.toContain(STILL_TO_CHECK)
    const read = await exec(runState(), 'get_component', { component: 'Button' })
    expect(read).not.toContain(STILL_TO_CHECK)
    expect(read).not.toContain(ALL_CHECKED)
  })

  it('names a few of the frames showing a component, and counts the rest', () => {
    const line = stillToCheck(
      [{ frameIds: ['a'] }, { frameIds: ['m', 'b', 'c', 'd', 'e', 'f'], component: { id: 'c1', name: 'Button' } }],
      (id) => id.toUpperCase(),
    )
    expect(line).toBe(
      'Still to check before you finish: screenshot_frame "A" (a); component Button: screenshot_frame any one of "M" (m), "B" (b), "C" (c), "D" (d) (or 2 more using it), or screenshot_component.',
    )
  })
})

/* ---- whole runs ---- */

let cardCount = 0

/** Queue one card, run the resident on it, and answer the card once it settles. */
async function runCard(model: unknown, given: Partial<AgentTask> = {}, another = false): Promise<AgentTask> {
  const id = `card-${++cardCount}`
  const card: AgentTask = {
    id,
    agentName: '',
    color: '#000',
    status: 'make the button corners square',
    startedAt: 1000,
    queuedBy: 'Ann',
    queuedByUserId: OWNER,
    stage: 0,
    ...given,
  }
  actions.hydrateLogs({
    tasks: new Map([[canvasId, another ? [card, { ...card, id: 'also', status: 'Edit the notes' }] : [card]]]),
    feedback: new Map(),
    decisions: new Map(),
    proposals: new Map(),
  })
  mocks.pickRunner.mockResolvedValue(model)
  resident.onFeedback(canvasId)
  const settled = async () => (await actions.tasks(canvasId)).find((t) => t.id === id)
  await vi.waitFor(
    async () => {
      const card = await settled()
      expect(card?.endedAt ?? card?.failedAt).toBeDefined()
    },
    { timeout: 5000 },
  )
  return (await settled())!
}

it.each([true, false])(
  'runs the selected subscription model without a host grant (catalog available: %s)',
  async (live) => {
    const { orbitModel } = await import('../server/agentModel.ts')
    const model = 'gpt-6.3-astra'
    const runner = await orbitModel(
      {
        userId: OWNER,
        kind: 'chatgpt',
        enabled: true,
        connectedAt: 1,
        model: 'gpt-6.2-astra',
        accessToken: 'test',
        refreshToken: 'test',
        expiresAt: Date.now() + 3600000,
      },
      { provider: 'chatgpt', model, effort: 'high' },
    )
    let lookups = 0
    const bodies: { model: string; input: unknown[]; tools: { type: string; name?: string }[] }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('/models?')) {
        lookups++
        if (!live) return new Response(null, { status: 503 })
        return Response.json({
          models: [
            { slug: 'gpt-6.2-astra', base_instructions: 'account default' },
            { slug: model, model_messages: { instructions_template: 'Astra profile' }, web_search_tool_type: 'text' },
          ],
        })
      }
      bodies.push(JSON.parse(String(init?.body)))
      const output =
        bodies.length === 1
          ? [editNotes(), shot(notesId)].map(({ id, name, input }) => ({
              type: 'function_call',
              call_id: id,
              name,
              arguments: JSON.stringify(input),
            }))
          : [{ type: 'message', content: [{ type: 'output_text', text: 'Updated.' }] }]
      return Response.json({ output })
    })
    const card = await runCard(runner, { status: 'Edit the notes' })
    expect(card.failureReason).toBeUndefined()
    expect(lookups).toBe(1)
    expect(bodies).toHaveLength(2)
    const first = bodies[0]!
    expect(first).toMatchObject({ model, reasoning: { effort: 'high' } })
    expect(first.tools.some((t) => t.type === 'web_search' || t.name?.startsWith('workspace_'))).toBe(false)
    expect(first.input).toMatchObject([
      ...(live ? [{ role: 'developer', content: [{ text: 'Astra profile' }] }] : []),
      { role: 'developer', content: [{ text: expect.stringContaining('shared Tondo canvas') }] },
      { role: 'user', content: [{ text: expect.stringContaining('Edit the notes') }] },
    ])
    expect(bodies[1]!.input.slice(0, first.input.length)).toEqual(first.input)
    expect(JSON.stringify(bodies[1]!.input).match(/Astra profile/g) ?? []).toHaveLength(live ? 1 : 0)
    expect(JSON.stringify(card)).not.toContain('Astra profile')
  },
)

it('shows live progress before the first tool, during drafting and at inspection, then clears it', async ({
  onTestFinished,
}) => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  onTestFinished(unstubAllEnvs)
  const touch = vi.fn()
  actions.wire(() => {}, touch)
  let turn = 0
  const card = await runCard({
    provider: 'chatgpt',
    label: 'ChatGPT',
    userId: OWNER,
    run(req: AgentTurnRequest) {
      if (turn++ === 0) {
        req.onToolStart?.('code_mode')
        req.onToolProgress?.('code_mode', 4123)
        const observer = req.observeToolInput?.('code_mode')
        observer?.push('store("private-scratch", `<svg viewBox="0 0 8 8">')
        req.onToolProgress?.('code_mode', 5391)
        observer?.dispose()
        req.onToolStart?.('edit_frame_html')
        return Promise.resolve({ stop_reason: 'tool_use', content: [editNotes(), shot(notesId)] })
      }
      return Promise.resolve({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Updated.' }] })
    },
  })
  expect(card.failureReason).toBeUndefined()
  const activity = touch.mock.calls.filter((args) => args[3] !== undefined).map((args) => args.slice(2, 4))
  expect(activity[0]).toEqual([null, 'Reading the brief…'])
  expect(JSON.stringify(activity)).not.toMatch(/script|KB|Drawing illustrations/i)
  expect(JSON.stringify([touch.mock.calls, card])).not.toContain('private-scratch')
  expect(card.orbitActivity?.some((step) => step.text.includes('4.1 KB'))).toBe(false)
  expect(activity).toContainEqual([undefined, 'Updating the design…'])
  expect(activity).toContainEqual([notesId, 'Checking “Notes”…'])
  expect(activity).toContainEqual([null, null])
  expect((await actions.tasks(canvasId)).filter((task) => !task.queuedBy).map((task) => task.status)).toEqual([
    'Reading the brief…',
  ])
})

it('can show a styled section between Code Mode calls and finish the same screen', async ({ onTestFinished }) => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  onTestFinished(unstubAllEnvs)
  const first = '<html><head><style>main{color:navy}</style></head><body><main>Schedule</main>'
  const last = '<footer>Opening hours</footer></body></html>'
  const scripts = [
    `const {id} = await tools.create_frame({name:"Timetable",width:402,height:874,html:""})
     store("screen",id)
     await tools.append_frame_html({frame_id:id,start:true,html_chunk:${JSON.stringify(first)}})`,
    `const frame_id = load("screen")
     await tools.append_frame_html({frame_id,done:true,html_chunk:${JSON.stringify(last)}})
     await tools.screenshot_frame({frame_id})`,
  ]
  const seen: string[] = []
  const run = vi.fn(async (_req: AgentTurnRequest) => {
    const frame = store.getCanvas(canvasId)?.frames.find((f) => f.name === 'Timetable')
    if (frame) seen.push(frame.html)
    const code = scripts.shift()
    if (!code) return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Ready.' }] }
    return { stop_reason: 'tool_use', content: [call('code_mode', { code })] }
  })
  const card = await runCard(
    {
      provider: 'chatgpt',
      label: 'ChatGPT',
      userId: OWNER,
      capabilities: async () => ({ toolMode: 'code_mode_only' }),
      run,
    },
    { status: 'Build a timetable' },
  )
  expect(card.failureReason).toBeUndefined()
  const request = run.mock.calls[0]![0]
  expect(request.system.some((block) => block.text.includes('whole brief'))).toBe(true)
  expect(request.tools.find((t) => t.name === 'code_mode')?.description).not.toContain('same script that builds it')
  expect(seen).toEqual([first, first + last])
})

it('reports pending screens for local scripts without assigning a cursor or exposing source', async ({
  onTestFinished,
}) => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  onTestFinished(unstubAllEnvs)
  const { recentAttempts } = await import('../server/orbit/diagnostics.ts')
  const touch = vi.fn()
  actions.wire(() => {}, touch)
  const { recordRun, flushReplays } = await import('../server/orbit/replay.ts')
  const recordings = await import('../server/orbit/replayStore.ts')
  const log: { kind: string; data: { id: string; input: { code: string }; source: string; delta: string } }[] = []
  vi.spyOn(recordings, 'beginReplay').mockImplementation((attempt, userId, context) =>
    recordRun(attempt, { ...context(), userId }, async (_, batch) => {
      log.push(...JSON.parse(batch))
    }),
  )
  const scripts = [
    `const ids = []
     for (const name of ["One","Two","Three"]) {
       const {id} = await tools.create_frame({name,width:402,height:874,html:""})
       ids.push(id)
     }
     store("ids",ids)`,
    'store("private-scratch","draft")',
    'text(load("private-scratch"))',
    'store("body",' + JSON.stringify(page('<main>Gift box screen</main>')) + ')',
    'await tools.set_frame_html({frame_id:load("ids")[0],html:load("body")})',
    `const ids = load("ids")
     for (const frame_id of ids.slice(1)) await tools.set_frame_html({frame_id,html:load("body")})
     for (const frame_id of ids) await tools.screenshot_frame({frame_id})`,
  ]
  const original = [...scripts]
  const card = await runCard(
    {
      provider: 'chatgpt',
      label: 'ChatGPT',
      userId: OWNER,
      capabilities: async () => ({ toolMode: 'code_mode_only' }),
      async run(req: AgentTurnRequest) {
        const code = scripts.shift()
        if (!code) return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Ready.' }] }
        req.onToolStart?.('code_mode')
        req.onToolProgress?.('code_mode', Buffer.byteLength(code))
        const observer = code.includes('tools.create_frame') ? req.observeToolInput?.('code_mode') : undefined
        if (observer) {
          const start = code.indexOf('tools.create_frame')
          const end = code.indexOf('ids.push')
          observer.push(code.slice(0, start))
          observer.push(code.slice(start, end))
          expect(touch.mock.calls.at(-1)?.[5]?.upcoming).toHaveLength(3)
          expect(touch.mock.calls.some((args) => args[5]?.reserve)).toBe(false)
          observer.push(code.slice(end))
        }
        const script = call('code_mode', { code })
        req.onToolCall?.(script, [script])
        observer?.dispose(script.id)
        return { stop_reason: 'tool_use', content: [script] }
      },
    },
    { status: 'Build three gift box screens' },
  )
  await flushReplays()
  expect(log.filter((e) => e.kind === 'call').map((e) => e.data.input.code)).toEqual(original)
  expect(
    log
      .filter((e) => e.kind === 'delta')
      .map((e) => e.data.delta)
      .join(''),
  ).toBe(original[0])
  expect(log.filter((e) => e.kind === 'execute' && e.data.source === 'script')).toHaveLength(9)
  expect(log.find((e) => e.kind === 'dispose')?.data).toMatchObject({
    callId: log.find((e) => e.kind === 'call')?.data.id,
  })
  expect(log.filter((e) => e.kind === 'result')).toHaveLength(6)
  expect(log.at(-1)?.kind).toBe('end')
  expect(card.failureReason).toBeUndefined()
  const activity = touch.mock.calls.map((args) => args.slice(2, 4))
  expect(touch.mock.calls.some((args) => args[5]?.upcoming?.length === 3)).toBe(true)
  expect(activity).toContainEqual([undefined, 'Creating 3 screens…'])
  expect(JSON.stringify(activity)).not.toMatch(/script|KB|No tools called/i)
  const events = recentAttempts()[0]!.events
  expect(events.some((e) => e.toolMode === 'code_mode_only')).toBe(true)
  expect(events.filter((e) => e.phase === 'cell').map((e) => [e.nestedCalls, e.emptyFrames])).toEqual([
    [3, 3],
    [0, 3],
    [0, 3],
    [0, 3],
    [1, 2],
    [5, 0],
  ])
  const firstScript = events.find((e) => e.phase === 'script-start')!
  expect(firstScript.outline).toContain('tools . create_frame')
  expect(events.filter((e) => e.phase === 'tool-start' && e.script === firstScript.script)).toMatchObject(
    Array(3).fill({
      tool: 'create_frame',
      source: 'script',
      arguments: { width: 402, height: 874, html: { chars: 0 } },
    }),
  )
  const created = events.filter((e) => e.phase === 'tool' && e.tool === 'create_frame').map((e) => e.createdFrame)
  expect(created).toEqual([1, 2, 3])
  expect(
    events.filter((e) => e.phase === 'tool-start' && e.tool === 'set_frame_html').map((e) => e.arguments?.frame_id),
  ).toEqual(created)
  expect(JSON.stringify({ events, activity })).not.toContain('private-scratch')
})

it('offers stock photography only when configured and keeps the feed check available', async () => {
  const { toolsForRun } = await import('../server/resident/toolSchemas.ts')
  const search = await import('../server/imageSearch.ts')
  const enabled = vi.spyOn(search, 'photoSearchEnabled').mockReturnValue(false)
  const names = () => toolsForRun(false, false).map((tool) => tool.name)
  expect(names()).not.toContain('search_images')
  expect(names()).toContain('search_icons')
  enabled.mockReturnValue(true)
  expect(names()).toContain('search_images')
  const shot = toolsForRun(false, false).find((tool) => tool.name === 'screenshot_frame')
  expect(shot?.input_schema.properties).toHaveProperty('feed_preview')
})

it('hands the reviewer the live work and last response without replaying the designer’s tools', async () => {
  const prompts: string[] = []
  const card = await runCard(
    {
      provider: 'claude-local',
      label: 'Claude CLI',
      userId: OWNER,
      async runHarness(req: LocalHarnessRequest) {
        prompts.push(req.prompt)
        if (prompts.length === 1) {
          await req.execute(editNotes())
          await req.execute(shot(notesId))
          return { success: true, text: 'Renamed the heading. Check alignment.' }
        }
        await req.execute(shot(notesId))
        return { success: true, text: 'Heading aligned.' }
      },
    },
    { status: 'Update the heading and check alignment', pipeline: [DEFAULT_ROLE_ID, 'polish'] },
  )
  expect(card.reply).toBe('Heading aligned.')
  expect(prompts).toHaveLength(2)
  expect(prompts[0]).not.toContain(notesId)
  expect(prompts[1]).toContain('stage 2 of 2')
  expect(prompts[1]).toContain('Renamed the heading. Check alignment.')
  expect(prompts[1]).toContain(notesId)
  expect(prompts[1]).toContain(new Date(store.getFrame(notesId)!.updatedAt).toISOString())
  for (const hidden of [hoursId, 'Pools', 'tool_result']) expect(prompts[1]).not.toContain(hidden)
})

it('leaves an unscoped redesign brief in charge of the deliverables', async () => {
  const status = 'Redesign the site at https://example.com in one frame'
  const prompts: string[] = []
  await runCard(
    {
      provider: 'claude-local',
      label: 'Claude CLI',
      userId: OWNER,
      runHarness(req: LocalHarnessRequest) {
        prompts.push(req.system + req.prompt)
        return Promise.resolve({ success: false, text: 'End of test' })
      },
    },
    { status },
  )
  expect(prompts[0]).toContain(status)
  expect(prompts[0]).toContain('as_reference=true')
  expect(prompts[0]).not.toMatch(/TWO drafts|audit-first|Direction A|pick ONE exemplar|import_webpage FIRST/i)
})

const LIMIT: LocalAgentResult = { success: false, text: 'Reached maximum number of turns (200)', limitReached: true }

it('uses only this card’s live Orbit references and pauses before a turn if its element is gone', async () => {
  const frame = actions.createFrame(
    canvasId,
    {
      name: 'Selected',
      width: 300,
      height: 100,
      html: page('<h1 data-tondo-id="abc123">Headline</h1>'),
      x: 0,
      y: 0,
    },
    actor(),
  )!
  actions.setGuideline(canvasId, 'brand-guide', 'Private guideline content', actor())
  const instructions = vi
    .spyOn(await import('../server/orbit/instructions.ts'), 'readOrbitInstructions')
    .mockResolvedValue({
      project: { text: 'Use the current palette', canEdit: true },
      organization: { text: 'Unselected team guidance', canEdit: false },
    })
  const scope = { frameId: frame.id, selector: '[data-tondo-id="abc123"]', elementId: 'abc123' }
  const run = vi.fn((_req: AgentTurnRequest) => Promise.resolve({ stop_reason: 'refusal', content: [] }))
  const model = { provider: 'anthropic-key', label: 'Mock', userId: OWNER, run }
  await runCard(model, {
    scope,
    context: {
      scope,
      references: [
        { kind: 'frame', frameId: hoursId },
        { kind: 'guideline', name: 'brand-guide' },
        { kind: 'brand' },
        { kind: 'project' },
      ],
    },
  })
  const prompt = run.mock.calls[0]?.[0].messages[0]?.content
  expect(prompt).toContain(scope.selector)
  expect(prompt).toContain('reference frame ' + hoursId)
  expect(prompt).toContain('get_guidelines with name=brand-guide')
  expect(prompt).toContain('get_tokens')
  expect(prompt).not.toContain('Private guideline content')
  expect(instructions).toHaveBeenCalledWith(canvasId, OWNER)
  expect(prompt).toContain('Use the current palette')
  expect(prompt).not.toContain('Unselected team guidance')
  const gone = await runCard(model, { scope, context: { scope: { ...scope, elementId: 'def456' } } })
  expect(gone.failureReason).toContain('no longer available')
  expect(run).toHaveBeenCalledTimes(1)
})

it('looks up design resources on demand from both the CLI and API startup prompts', async () => {
  const canvas = store.getCanvas(canvasId)!
  const guide = '# Sheet spacing\nUse the footer inset from the approved spacing scale.'
  actions.setGuideline(canvasId, 'sheet-spacing', guide, actor())
  canvas.tokens = [{ name: '--sheet-inset', type: 'spacing', value: '12px', order: 0, updatedAt: 1, updatedBy: OWNER }]
  canvas.components![0]!.description = 'Shared pool booking button'

  const prompts: string[] = []
  const task = { status: 'Fix the padding', scope: { frameId: notesId, selector: '#sheet' } }
  await runCard(
    {
      provider: 'claude-local',
      label: 'Claude CLI',
      userId: OWNER,
      runHarness(req: LocalHarnessRequest) {
        prompts.push(req.system + req.prompt)
        return Promise.resolve({ success: false, text: 'End of test' })
      },
    },
    task,
  )
  await runCard(
    {
      provider: 'anthropic-key',
      label: 'Claude API',
      userId: OWNER,
      run(req: AgentTurnRequest) {
        prompts.push(JSON.stringify([req.system, req.messages[0]]))
        return Promise.resolve({ stop_reason: 'refusal', content: [] })
      },
    },
    task,
  )

  expect(prompts).toHaveLength(2)
  for (const prompt of prompts) {
    expect(prompt).toContain('#sheet')
    expect(prompt).toContain('list_guidelines')
    expect(prompt).not.toContain('approved spacing scale')
    expect(prompt).not.toContain('--sheet-inset')
    expect(prompt).not.toContain('Shared pool booking button')
    expect(prompt).not.toContain('Hosted fonts, which render')
  }
  const state = runState()
  expect(JSON.parse(await exec(state, 'list_guidelines', {})).guidelines).toEqual([
    expect.objectContaining({ name: 'sheet-spacing', summary: 'Sheet spacing' }),
  ])
  expect(await exec(state, 'get_guidelines', { name: 'Sheet-Spacing' })).toBe(guide)
  expect(await exec(state, 'get_tokens', { name_pattern: '--sheet-*' })).toContain('--sheet-inset')
  expect(await exec(state, 'list_components', { query: 'pool booking' })).toContain('Shared pool booking button')
  expect(JSON.parse(await exec(state, 'list_fonts', {})).webFonts.length).toBeGreaterThan(0)
})

describe('a run on the Claude Plan', () => {
  it('sends the same selected edit on a 10-frame and a 1,600-frame canvas', async () => {
    const canvas = store.getCanvas(canvasId)!
    const target = store.getFrame(notesId)!
    const unrelatedHtml = page('x'.repeat(65_000))
    const prompts: string[] = []
    for (const size of [10, 1600]) {
      while (canvas.frames.length < size) {
        const id = `unrelated-${canvas.frames.length}`
        canvas.frames.push({ ...target, id, name: id, html: unrelatedHtml })
      }
      await runCard(
        {
          provider: 'claude-local',
          label: 'Claude CLI',
          userId: OWNER,
          runHarness: (req: LocalHarnessRequest) => {
            expect(req.tools.map((tool) => tool.name)).toContain('list_frames')
            expect(req.prompt).toContain(notesId)
            expect(req.prompt).toContain('#sheet')
            expect(req.prompt).toContain(hoursId)
            prompts.push(req.system + '\n' + req.prompt)
            return Promise.resolve({ success: false, text: 'End of test' })
          },
        },
        { status: 'Fix the bottom padding', scope: { frameId: notesId, selector: '#sheet' }, attachments: [hoursId] },
      )
    }
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).not.toContain('unrelated-')
    expect(prompts[1]).toBe(prompts[0])
  })

  it.each([
    ['finishes a component change checked on one screen using it', () => [squareCorners(), shot(bookedId)], undefined],
    ['still fails a change nobody looked at', () => [editNotes()], /could not verify/],
    /* a later call means the screenshot's answer reached the model */
    [
      'never invents a successful reply when the harness hits its limit',
      () => [squareCorners(), shot(poolId), call('get_component', { component: 'Button' })],
      /hit its limit/,
      LIMIT,
    ],
    ['does not count a screenshot the limit cut off', () => [squareCorners(), shot(poolId)], /hit its limit/, LIMIT],
  ])('%s', async (_name, script, failure, result: LocalAgentResult = { success: true, text: 'Done.' }) => {
    const card = await runCard({
      provider: 'claude-local',
      label: 'Claude CLI (sonnet)',
      userId: OWNER,
      run: vi.fn(),
      runHarness: vi.fn(async (req: LocalHarnessRequest) => {
        for (const block of script()) await req.execute(block)
        return result
      }),
    })
    if (failure) expect(card.failureReason).toMatch(failure)
    else expect([card.failureReason, card.endedAt]).toEqual([undefined, expect.any(Number)])
  })
})

describe('a run through the API', () => {
  it('reuses the API cache group across cards while keeping fresh task history', async () => {
    const requests: AgentTurnRequest[] = []
    const model = {
      provider: 'openai-key',
      label: 'Astra',
      userId: OWNER,
      run: async (req: AgentTurnRequest) => {
        requests.push(req)
        return { stop_reason: 'refusal', content: [] }
      },
    }
    await runCard(model)
    await runCard(model, { status: 'Another task' })
    const [first, second] = requests
    expect(first?.cacheKey).toMatch(/^[a-f0-9]{64}$/)
    expect(second?.cacheKey).toBe(first?.cacheKey)
    expect(second?.messages).toHaveLength(1)
    expect(second?.messages[0]?.content).toContain('Another task')
    await runCard({ ...model, provider: 'chatgpt' })
    expect(requests[2]?.cacheKey).not.toBe(first?.cacheKey)
  })
  it('explains how to get a frame ID after a truncated edit without duplicating existing frames', async () => {
    const prompts: string[] = []
    await runCard({
      provider: 'anthropic-key',
      label: 'Claude (sonnet)',
      userId: OWNER,
      run: async (req: AgentTurnRequest) => {
        prompts.push(String(req.messages.at(-1)?.content))
        if (prompts.length === 1) return { stop_reason: 'tool_use', content: [editNotes()] }
        if (prompts.length === 2) return { stop_reason: 'max_tokens', content: [] }
        if (prompts.length === 3) return { stop_reason: 'tool_use', content: [shot(notesId)] }
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] }
      },
    })
    expect(prompts[2]).toMatch(/create_frame.*empty string.*append_frame_html.*existing frame.*begin_frame_rewrite/)
    expect(prompts[2]).toContain('existing frame ID')
  })

  /** A model whose turns are `turns` in order (no tools: it finishes), and the reminders it was sent. */
  async function runApi(turns: (() => Anthropic.ToolUseBlockParam[])[]) {
    let turn = 0
    const reminders: string[] = []
    const card = await runCard({
      provider: 'anthropic-key',
      label: 'Claude (sonnet)',
      userId: OWNER,
      run: vi.fn(async (req: AgentTurnRequest) => {
        const last = req.messages[req.messages.length - 1]
        if (typeof last?.content === 'string' && last.content.includes(REMINDER)) reminders.push(last.content)
        const blocks = turns[turn++]?.() ?? []
        return {
          stop_reason: blocks.length ? 'tool_use' : 'end_turn',
          content: blocks.length ? blocks : [{ type: 'text', text: 'Done.' }],
        }
      }),
    })
    return { card, reminders }
  }

  it.each([
    [
      'another frame',
      () => call('edit_frame_html', { frame_id: hoursId, old_str: 'Open late', new_str: 'Open till ten' }),
      () => hoursId,
    ],
    [
      'the frame it had just checked',
      () => call('edit_frame_html', { frame_id: notesId, old_str: 'Pools', new_str: 'Pools near you' }),
      () => notesId,
    ],
  ])('is reminded again when its fix-up changes %s', async (_what, fixUp, checked) => {
    const { card, reminders } = await runApi([
      () => [editNotes()],
      () => [],
      () => [shot(notesId), fixUp()],
      () => [],
      () => [shot(checked())],
    ])
    expect(reminders).toHaveLength(2)
    expect(card.endedAt).toBeDefined()
  })

  it('names a component change in the reminder, and fails a run that never looks', async () => {
    const { card, reminders } = await runApi([() => [squareCorners()]])
    /* a few reminders, then the safety check stands */
    expect(reminders).toHaveLength(3)
    expect(reminders[0]).toContain('component Button')
    expect(card.failureReason).toMatch(/could not verify/)
  })
})

describe('finishing a card', () => {
  const unreachable = () => call('view_website', { url: 'https://unreachable.example' })
  const WEBSITE = /The website returned HTTP 404\. .*attach screenshots/
  beforeEach(() => {
    vi.spyOn(website, 'viewWebsite').mockRejectedValue(
      new WebsiteCaptureUnavailableError('The website returned HTTP 404'),
    )
  })

  /** A Claude Plan run making `steps` in order (a call, or something done beside the run);
   *  the card and every call's result. */
  async function onPlan(
    steps: (Anthropic.ToolUseBlockParam | (() => Promise<unknown>))[],
    given?: Partial<AgentTask>,
    reply = 'Done.',
  ) {
    const results: Anthropic.ToolResultBlockParam[] = []
    let prompt = ''
    const card = await runCard(
      {
        provider: 'claude-local',
        label: 'Claude CLI (sonnet)',
        userId: OWNER,
        run: vi.fn(),
        runHarness: vi.fn(async (req: LocalHarnessRequest) => {
          prompt = req.prompt
          for (const step of steps)
            if (typeof step === 'function') await step()
            else results.push(await req.execute(step))
          return { success: true, text: reply }
        }),
      },
      given,
    )
    return { card, results, prompt }
  }

  /** An API run making one turn of each of `turns`, then finishing; the card, every call's
   *  result and every nudge the run sent the model. */
  async function onApi(turns: Anthropic.ToolUseBlockParam[][], given: Partial<AgentTask> = {}, another = false) {
    const results: Anthropic.ToolResultBlockParam[] = []
    const nudges: string[] = []
    let turn = 0
    const model = {
      provider: 'anthropic-key',
      label: 'Claude (sonnet)',
      userId: OWNER,
      run: vi.fn(async (req: AgentTurnRequest) => {
        const last = req.messages[req.messages.length - 1]
        if (typeof last?.content === 'string') nudges.push(last.content)
        else if (turn > 0)
          for (const block of last?.content ?? []) if (block.type === 'tool_result') results.push(block)
        const blocks = turns[turn++] ?? []
        return {
          stop_reason: blocks.length ? 'tool_use' : 'end_turn',
          content: blocks.length ? blocks : [{ type: 'text', text: 'Done.' }],
        }
      }),
    }
    const card = await runCard(model, given, another)
    return { card, results, prompt: nudges[0], nudges: nudges.slice(1), system: model.run.mock.calls[0]?.[0].system }
  }

  it('compares a new interface across screens without a campaign keyword or a second capture', async () => {
    const { default: sharp } = await import('sharp')
    const jpeg = await sharp({ create: { width: 390, height: 844, channels: 3, background: 'white' } })
      .jpeg()
      .toBuffer()
    vi.mocked(screenshot.renderFrame).mockResolvedValue(jpeg)
    let turn = 0
    const requests: string[] = []
    const card = await runCard(
      {
        provider: 'chatgpt',
        label: 'ChatGPT',
        userId: OWNER,
        run(req: AgentTurnRequest) {
          requests.push(JSON.stringify(req.messages))
          const names = ['Select a slot', 'Review booking']
          if (turn++ === 0)
            return Promise.resolve({
              stop_reason: 'tool_use',
              content: names.map((name) =>
                call('create_frame', { name, width: 390, height: 844, html: page(`<main><h1>${name}</h1></main>`) }),
              ),
            })
          if (turn === 2)
            return Promise.resolve({
              stop_reason: 'tool_use',
              content: store
                .getCanvas(canvasId)!
                .frames.filter((f) => names.includes(f.name))
                .map((f) => shot(f.id)),
            })
          return Promise.resolve({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] })
        },
      },
      { status: 'Készíts két képernyőt időpontfoglaláshoz.' },
    )
    expect(card.failureReason).toBeUndefined()
    expect(requests[2]).toContain('Frame comparison:')
    expect(requests[2]).not.toContain('Check continuity')
    expect(requests[2]).not.toContain('Feed review')
    expect(screenshot.renderFrame).toHaveBeenCalledTimes(2)
  })

  it('checks four ad renders at both sizes in one tool turn', async () => {
    const { default: sharp } = await import('sharp')
    const ads = ['Poster', 'Sauce', 'Portrait', 'Breakfast'].map((name, index) =>
      actions.createFrame(
        canvasId,
        { name, width: 1080, height: 1350, html: page('<h1>Draft</h1>'), x: 1160 * index, y: 0 },
        actor(),
      )!,
    )
    const jpeg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer()
    vi.mocked(screenshot.renderFrame).mockResolvedValue(jpeg)
    const changes = ads.map((frame) =>
      call('edit_frame_html', { frame_id: frame.id, old_str: 'Draft', new_str: frame.name }),
    )
    const checks = ads.map((frame) => call('screenshot_frame', { frame_id: frame.id, feed_preview: true }))
    const { card, results, nudges, system } = await onApi([changes, checks], {
      status: 'Update four social ads for example.com',
    })
    expect(card.failureReason).toBeUndefined()
    expect(nudges).toEqual([])
    expect(JSON.stringify(system)).not.toMatch(
      /When the brief calls for ad creative|For original work, choose|For a new series/,
    )
    expect(screenshot.renderFrame).toHaveBeenCalledTimes(4)
    for (const check of checks) {
      const blocks = results.find((result) => result.tool_use_id === check.id)?.content
      if (!Array.isArray(blocks)) throw new Error('Missing tool images')
      expect(blocks.filter((block) => block.type === 'image')).toHaveLength(check === checks.at(-1) ? 3 : 2)
    }
    const last = results.at(-1)!
    expect(text(last)).toContain('Frame comparison:')
    expect(text(last)).not.toContain('Art direction check')
    expect(text(last)).toContain('nearly identical')
    for (const frame of ads) expect(text(last)).toContain(frame.id)
    const sheet = Array.isArray(last.content) && last.content.filter((block) => block.type === 'image').at(-1)
    if (!sheet || sheet.source.type !== 'base64') throw new Error('Missing comparison sheet')
    expect(await sharp(Buffer.from(sheet.source.data, 'base64')).metadata()).toMatchObject({ width: 768, height: 1012 })
  })

  it('reports successful image generation and separates component mains from verified designs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const generator = await import('../server/imageGen.ts')
    const assets = await import('../server/assets.ts')
    vi.spyOn(generator, 'generateImage')
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({
        buf: Buffer.from('test'),
        mime: 'image/webp',
        width: 1024,
        height: 1024,
        preview: { data: 'cHJldmlldw==', mime: 'image/jpeg' },
        billedTo: 'server',
      })
    vi.spyOn(assets, 'createAsset').mockResolvedValue({ id: 'asset', mime: 'image/webp', ext: 'webp', size: 4 })
    const generate = () => call('generate_image', { prompt: 'private photo prompt' })
    const { card } = await onApi([
      [generate()],
      [generate()],
      [editNotes(), shot(notesId)],
      [call('update_frame', { frame_id: mainFrameId, width: 368, height: 120 }), shot(mainFrameId)],
    ])
    expect(card.reply).toContain('Orbit generated 1 image')
    const logs = log.mock.calls.map((args) => String(args[0])).join('\n')
    expect(logs).toContain('name=generate_image outcome=error durationMs=')
    expect(logs).toContain('componentMains=1 deliverables=1 capturedDeliverables=1 imagesGenerated=1')
    expect(logs).not.toContain('private photo prompt')
  })

  const noChange = (answer = 'The labels are easy to read.') =>
    call('finish_without_changes', { reason: 'review', answer })

  it('uses a canvas file in a script edit and requires visual verification even after the script throws', async () => {
    const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
    stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
    const files = await import('../server/canvasFiles.ts')
    const list = vi.spyOn(files, 'listFiles').mockResolvedValue({
      files: [
        {
          id: 'hero',
          source_canvas_id: canvasId,
          uploaded_at: new Date(0).toISOString(),
          mime: 'image/png',
          size: 125,
          url: 'https://example.org/a/hero.png',
          description: 'Pool',
        },
      ],
      next_offset: null,
    })
    try {
      const script = call('code_mode', {
        code: `
          const listing = ALL_TOOLS.find(t => t.name === 'list_files')
          if (!listing || JSON.stringify(listing).includes('workspace')) throw new Error('Unreachable file source')
          const {files} = await tools.list_files({})
          await tools.edit_frame_html({ frame_id: '${notesId}', old_str: 'Lanes', new_str: '<img src="' + files[0].url + '">' })
          throw new Error('test failure')
        `,
      })
      const { card, results, nudges } = await onApi([[script], [noChange()], [], [shot(notesId)]], {
        status: 'Use the pool image in Notes',
      })
      expect(list).toHaveBeenCalledWith({ canvasId, userId: OWNER, scope: undefined }, undefined)
      expect(store.getFrame(notesId)?.html).toContain('<img src="https://example.org/a/hero.png">')
      expect(results[0]).toMatchObject({
        is_error: true,
        content: expect.stringContaining('Inspect the current state'),
      })
      expect(results[1]?.is_error).toBe(true)
      expect(nudges.join(' ')).toContain(REMINDER)
      expect(card.failedAt).toBeUndefined()
      expect(card.endedAt).toBeDefined()
    } finally {
      unstubAllEnvs()
    }
  })

  it('puts the completion instruction beside the request only when the tool is available', async () => {
    const review = { status: 'Please review this design.' }
    expect((await onPlan([noChange()], review)).prompt).toContain('finish_without_changes')
    expect((await onApi([[noChange()]], review)).prompt).toContain('finish_without_changes')
    expect((await onApi([], review, true)).prompt).toContain('finish_without_changes')
  })

  it('can clarify a request with duplicate targets before editing, in Orbit and a desktop harness', async () => {
    const canvas = store.getCanvas(canvasId)!
    const viewingPageId = canvas.pages![0]!.id
    const answer = 'Do you mean the cream version or the one on pink?'
    const request = { status: 'Move the date on one of the moth designs.', context: { viewingPageId } }
    const ask = call('finish_without_changes', { reason: 'clarification', answer })
    const before = JSON.stringify(canvas.frames)
    for (const result of [await onApi([[call('list_frames', {})], [ask]], request), await onPlan([ask], request)]) {
      expect(result.prompt).toContain(`page_id="${viewingPageId}"`)
      expect(result.prompt).toContain('clarification')
      expect(result.card.reply).toBe(answer)
      expect(result.card.failedAt).toBeUndefined()
      expect(result.card.context).toEqual({ viewingPageId })
      expect(result.card.scope).toBeUndefined()
    }
    expect(JSON.stringify(canvas.frames)).toBe(before)
  })

  it('can report a problem to Tondo during a review without losing the answer', async () => {
    const { card, results } = await onPlan(
      [
        call('report_issue', { category: 'bug', message: 'A preview was missing.' }),
        call('share_feedback', { category: 'idea', message: 'Show a placeholder.' }),
        noChange(),
      ],
      { status: 'Review only' },
    )
    expect(results.map((result) => !!result.is_error)).toEqual([false, false, false])
    expect(card.endedAt).toBeDefined()
  })

  it('accepts a scoped review after looking, with no push to edit', async () => {
    const { card, results, nudges } = await onApi([[shot(notesId)], [noChange()]], {
      status: 'Review only. Do not edit.',
      scope: { frameId: notesId },
    })
    expect(results.map((result) => !!result.is_error)).toEqual([false, false])
    expect(nudges).toEqual([])
    expect(card.endedAt).toBeDefined()
    expect(card.reply).toBe('The labels are easy to read.')
  })

  it('uses the acknowledgement even when the desktop supplies a fallback closing message', async () => {
    const { card } = await onPlan(
      [call('finish_without_changes', { reason: 'stop', answer: 'Paused.' })],
      { status: '先暂停吧' },
      'OpenCode finished without a closing message.',
    )
    expect(card.endedAt).toBeDefined()
    expect(card.reply).toBe('Paused.')
  })

  it('requires an actual answer and a valid reason', async () => {
    const silent = await onPlan(
      [noChange(' ')],
      { status: 'Review only' },
      'OpenCode finished without a closing message.',
    )
    expect(silent.card.failureReason).toMatch(/without changing/)
    const invalid = await onPlan([call('finish_without_changes', { reason: 'edit_failed', answer: 'Done.' })])
    expect(invalid.results[0]?.is_error).toBe(true)
    expect(invalid.card.failureReason).toMatch(/without changing/)
  })

  it('keeps closing tool tags out of the reply and rejects tags alone', async () => {
    const tags = '</answer>\n</invoke>'
    const review = { status: 'Review only' }
    const { card } = await onPlan([noChange('Try a clearer label. ' + tags)], review)
    expect(card.reply).toBe('Try a clearer label.')
    expect((await onPlan([noChange(tags)], review)).card.failureReason).toMatch(/without changing/)
  })

  it('can recover when the first reply omitted the tool', async () => {
    const { card, nudges } = await onApi([[], [noChange()]], { status: 'Any suggestions?' })
    expect(nudges[0]).toContain('finish_without_changes')
    expect(card.endedAt).toBeDefined()
  })

  it('still rejects a claim of work without a change or an explicit answer-only result', async () => {
    const { card, nudges } = await onApi([])
    expect(nudges).toHaveLength(1)
    expect(card.failureReason).toMatch(/without changing/)
  })

  it('does not let a review excuse a second queued request', async () => {
    const { card, results } = await onApi([[noChange()]], { status: 'Review only' }, true)
    expect(results[0]?.is_error).toBeFalsy()
    expect(card.endedAt).toBeDefined()
    await vi.waitFor(async () => {
      const other = (await actions.tasks(canvasId)).find((t) => t.id === 'also')
      expect(other?.failureReason).toMatch(/without changing/)
      expect(other?.reply).toBeUndefined()
    })
  })

  it('never applies one verified edit to two requests', async () => {
    const { card } = await onApi([[editNotes()], [shot(notesId)]], { status: 'Rename Lanes to Pools' }, true)
    expect(card.endedAt).toBeDefined()
    await vi.waitFor(async () =>
      expect((await actions.tasks(canvasId)).find((t) => t.id === 'also')?.failedAt).toBeDefined(),
    )
    expect(mocks.pickRunner).toHaveBeenCalledTimes(2)
  })

  it('requires recovery of a failed frame edit even after other work was verified', async () => {
    const bad = call('edit_frame_html', { frame_id: hoursId, old_str: 'absent', new_str: 'Closed' })
    const { card } = await onApi([[editNotes()], [shot(notesId)], [bad]])
    expect(card.failureReason).toMatch(/edit failed/)
    expect(card.reply).toBeUndefined()
    const fixed = await onApi([
      [bad],
      [call('edit_frame_html', { frame_id: hoursId, old_str: 'Open late', new_str: 'Closed' })],
      [shot(hoursId)],
    ])
    expect(fixed.card.endedAt).toBeDefined()
  })

  it('keeps content and layout retries independent, and permits correcting a missing frame ID', async () => {
    const state = resident.newRunState({ requesterId: OWNER })
    const run = (block: Anthropic.ToolUseBlockParam) => resident.execTool(block, canvasId, actor(), state)
    await run(call('edit_frame_html', { frame_id: notesId, old_str: 'absent', new_str: 'Closed' }))
    await run(call('update_frame', { frame_id: notesId, name: 'Updated' }))
    expect(state.failedFrameWrites.has(notesId)).toBe(true)
    await run(call('edit_frame_html', { old_str: 'Lanes', new_str: 'Pools' }))
    await run(editNotes())
    expect(state.failedFrameWrites.size).toBe(0)
  })

  it('rejects a failed edit followed by a no-change claim', async () => {
    const { card, results } = await onPlan([
      call('edit_frame_html', { frame_id: notesId, old_str: 'missing', new_str: 'Pools' }),
      noChange(),
    ])
    expect(results.map((result) => !!result.is_error)).toEqual([true, true])
    expect(card.failureReason).toMatch(/without changing/)
  })

  it('does not excuse an unchecked edit or let an edit follow a no-change result', async () => {
    const { card, results } = await onPlan([editNotes(), noChange()])
    expect(results[1]?.is_error).toBe(true)
    expect(card.failureReason).toMatch(/could not verify/)
    const later = await onPlan([noChange(), squareCorners()], { status: 'Review only' })
    expect(later.results.map((result) => !!result.is_error)).toEqual([false, true])
  })

  /* A website the run could not reach fails that one call, never the calls after it: the run
     carries on and is judged by its work. One that stops there to ask for screenshots, as the
     error tells it to, fails with the website's words and is not pushed to make the change. */
  it('fails only that call on the Claude Plan, and the work after it lands', async () => {
    const { card, results } = await onPlan([unreachable(), editNotes(), shot(notesId)])
    expect(results.map((result) => [!!result.is_error, text(result)])).toEqual([
      [true, expect.stringMatching(WEBSITE)],
      [false, expect.any(String)],
      [false, expect.any(String)],
    ])
    expect([card.failureReason, card.endedAt]).toEqual([undefined, expect.any(Number)])
  })

  it('fails only that call through the API, and the work after it lands', async () => {
    const { card, results } = await onApi([[unreachable()], [editNotes()], [shot(notesId)]])
    expect(results.map((result) => [!!result.is_error, text(result)])).toEqual([
      [true, expect.stringMatching(WEBSITE)],
      [false, expect.any(String)],
      [false, expect.any(String)],
    ])
    expect([card.failureReason, card.endedAt]).toEqual([undefined, expect.any(Number)])
  })

  it('fails a run that stops there with the website, on the Claude Plan', async () => {
    const { card } = await onPlan([unreachable()])
    expect(card.failureReason).toMatch(WEBSITE)
  })

  /* only the run's own work after it gets past it, a frame written again included */
  it.each([
    ['fails a run that stops there after checked work', () => [editNotes(), shot(notesId), unreachable()], WEBSITE],
    [
      'fails a run that stops there while someone else edits its frame',
      () => [
        editNotes(),
        shot(notesId),
        unreachable(),
        () => exec(runState(), 'edit_frame_html', { frame_id: notesId, old_str: 'Pools', new_str: 'Pools by Ben' }),
      ],
      WEBSITE,
    ],
    [
      'finishes a run that writes the same frame again after it',
      () => [
        editNotes(),
        unreachable(),
        call('edit_frame_html', { frame_id: notesId, old_str: 'Pools', new_str: 'Pools near you' }),
        shot(notesId),
      ],
      undefined,
    ],
  ])('%s', async (_name, steps, failure) => {
    const { card } = await onPlan(steps())
    if (failure) expect(card.failureReason).toMatch(failure)
    else expect([card.failureReason, card.endedAt]).toEqual([undefined, expect.any(Number)])
  })

  it('fails a run that stops there with the website through the API, without a push to change a frame', async () => {
    const { card, nudges } = await onApi([[unreachable()]])
    expect(nudges).toEqual([])
    expect(card.failureReason).toMatch(WEBSITE)
  })

  /* Brand Compliance reviews: its card asks for no change. Each website answers from its second visit. */
  it.each([
    ['finishes a read-only run that reaches the website on a later call', ['https://unreachable.example'], undefined],
    [
      'fails a read-only run that reaches one website of two',
      ['https://unreachable.example', 'https://acme.example'],
      WEBSITE,
    ],
  ])('%s', async (_name, sites, failure) => {
    const visited = new Set<string>()
    vi.mocked(website.viewWebsite).mockImplementation(async (url) => {
      if (visited.has(url))
        return {
          title: url,
          finalUrl: url,
          description: '',
          text: 'Acme',
          textTruncated: false,
          screenshot: Buffer.from('jpeg'),
          shotCropped: false,
          pageHeight: 800,
        }
      visited.add(url)
      throw new WebsiteCaptureUnavailableError('The website returned HTTP 404')
    })
    const view = (url: string) => call('view_website', { url })
    /* every website once, then the last one again */
    const { card, results } = await onPlan([...sites.map(view), view(sites[sites.length - 1]!)], {
      pipeline: ['brand'],
    })
    expect(results.map((result) => !!result.is_error)).toEqual([...sites.map(() => true), false])
    if (failure) expect(card.failureReason).toMatch(failure)
    else expect([card.failureReason, card.endedAt]).toEqual([undefined, expect.any(Number)])
  })
})

it('lets the external harness drive its own session with canvas tools even when Orbit Code Mode is enabled', async () => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  try {
    const runHarness = vi.fn(async (req: LocalHarnessRequest) => {
      await req.execute(editNotes())
      await req.execute(shot(notesId))
      return { success: true, text: 'Updated Notes.' }
    })
    const card = await runCard({ provider: 'claude-local', label: 'Claude CLI', userId: OWNER, runHarness })
    expect(runHarness).toHaveBeenCalledTimes(1)
    const request = runHarness.mock.calls[0]![0]
    const names = request.tools.map((tool) => tool.name)
    expect(names).toEqual(expect.arrayContaining(['read_file', 'edit_frame_html']))
    expect(names).not.toContain('code_mode')
    expect(names).not.toContain('generate_image')
    expect(request.system).not.toContain('Your role on this canvas is Orbit')
    expect(request.system).not.toContain('batch quick variations')
    expect(request.system).not.toContain('same script that builds it')
    expect(request.tools.find((t) => t.name === 'append_frame_html')?.description).toContain('start=true')
    expect(store.getFrame(notesId)?.html).toContain('Pools')
    expect(card.reply).toBe('Updated Notes.')
  } finally {
    unstubAllEnvs()
  }
})

it('lets API models inspect canvas data in Code Mode and still finish an unedited review', async () => {
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
  try {
    const seen: AgentTurnRequest[] = []
    const card = await runCard(
      {
        provider: 'anthropic-key',
        label: 'Mock',
        userId: OWNER,
        run: async (req: AgentTurnRequest) => {
          seen.push(req)
          if (seen.length === 1)
            return {
              stop_reason: 'tool_use',
              content: [
                call('code_mode', {
                  code: `
                    const {frames} = await tools.list_frames({query:'Notes'})
                    const html = await tools.get_frame_html({frame_id:frames[0].id})
                    return [html.includes('Lanes'), 'edit_frame_html' in tools, 'finish_without_changes' in tools]
                  `,
                }),
              ],
            }
          if (seen.length === 2)
            return {
              stop_reason: 'tool_use',
              content: [call('finish_without_changes', { reason: 'review', answer: 'Lanes' })],
            }
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }
        },
      },
      { status: 'Review Notes' },
    )
    expect(seen[0]?.tools.some((t) => t.name === 'code_mode')).toBe(true)
    expect(seen[1]?.messages.at(-1)).toMatchObject({ content: [{ content: '[true,true,false]' }] })
    expect(card.reply).toBe('Lanes')
    expect(card.endedAt).toBeDefined()
  } finally {
    unstubAllEnvs()
  }
})

function replyToCard(id: string, status: string, text: string) {
  const agentName = actor().name
  const task: AgentTask = {
    id,
    agentName,
    color: '#000',
    status,
    startedAt: 1,
    endedAt: 2,
    queuedBy: 'Ann',
    queuedByUserId: OWNER,
    reply: 'The blue one.',
    frameIds: [notesId],
  }
  const reply: TaskFeedback = {
    id: 'reply-' + id,
    taskId: task.id,
    canvasId,
    agentName,
    targetAgent: agentName,
    from: 'Ann',
    fromUserId: OWNER,
    text,
    at: 100,
  }
  return { task, reply }
}

it('keeps a follow-up retryable when every attempted frame write failed', async () => {
  const { task, reply } = replyToCard('rejected', 'A timetable', 'Add two alternatives')
  actions.hydrateLogs({
    tasks: new Map([[canvasId, [task]]]),
    feedback: new Map([[canvasId, [reply]]]),
    decisions: new Map(),
    proposals: new Map(),
  })
  const invalid = { width: 400, height: 300, html: '<p>Incomplete</p>' }
  mocks.pickRunner.mockResolvedValue({
    provider: 'claude-local',
    label: 'Mock',
    userId: OWNER,
    async runHarness(req: LocalHarnessRequest) {
      await req.execute(call('create_frame', { ...invalid, name: 'First' }))
      await req.execute(call('create_frame', { ...invalid, name: 'Second' }))
      return { success: true, text: 'Ready' }
    },
  })
  resident.onFeedback(canvasId)
  await vi.waitFor(() => expect(reply.completedAt ?? reply.failedAt).toBeDefined())
  expect(reply.completedAt).toBeUndefined()
  expect(reply.failureReason).toContain('without changing')
})

it('creates a follow-up design on the original page unless the tool specifies another', async () => {
  const canvas = store.getCanvas(canvasId)!
  const pages = canvas.pages!
  const viewed = { id: 'posters', name: 'Posters' }
  store.setPages(canvasId, [...pages, viewed])
  const { task, reply } = replyToCard('posters', 'A timetable', 'Add two alternatives')
  task.context = { viewingPageId: viewed.id }
  actions.hydrateLogs({
    tasks: new Map([[canvasId, [task]]]),
    feedback: new Map([[canvasId, [reply]]]),
    decisions: new Map(),
    proposals: new Map(),
  })
  const design = { width: 400, height: 300, html: page('<main><h1>Timetable</h1><p>Summer departures</p></main>') }
  const results: Anthropic.ToolResultBlockParam[] = []
  mocks.pickRunner.mockResolvedValue({
    provider: 'claude-local',
    label: 'Mock',
    userId: OWNER,
    vision: false,
    async runHarness(req: LocalHarnessRequest) {
      results.push(await req.execute(call('create_frame', { ...design, name: 'Implicit' })))
      results.push(await req.execute(call('create_frame', { ...design, name: 'Explicit', pageId: pages[0]!.id })))
      return { success: true, text: 'Ready' }
    },
  })
  resident.onFeedback(canvasId)
  await vi.waitFor(() => expect(reply.completedAt ?? reply.failedAt).toBeDefined(), { timeout: 5000 })
  expect(reply.failureReason).toBeUndefined()
  const frames = store.getCanvas(canvasId)!.frames
  expect(results.map(text)).toEqual([
    expect.stringContaining('created frame'),
    expect.stringContaining('created frame'),
  ])
  expect(frames.find((f) => f.name === 'Implicit')?.pageId).toBe(viewed.id)
  expect(frames.find((f) => f.name === 'Explicit')?.pageId).toBe(pages[0]!.id)
})

it('reminds a follow-up to check its edit before accepting the reply', async () => {
  const { task, reply } = replyToCard('labels', 'Update Notes', 'Rename Lanes to Pools')
  actions.hydrateLogs({
    tasks: new Map([[canvasId, [task]]]),
    feedback: new Map([[canvasId, [reply]]]),
    decisions: new Map(),
    proposals: new Map(),
  })
  const run = vi
    .fn()
    .mockResolvedValueOnce({ stop_reason: 'tool_use', content: [editNotes()] })
    .mockResolvedValueOnce({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Premature' }] })
    .mockResolvedValueOnce({ stop_reason: 'tool_use', content: [shot(notesId)] })
    .mockResolvedValueOnce({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Checked Pools' }] })
  mocks.pickRunner.mockResolvedValue({ provider: 'anthropic-key', label: 'Mock', userId: OWNER, run })
  resident.onFeedback(canvasId)
  await vi.waitFor(() => expect(reply.completedAt ?? reply.failedAt).toBeDefined())
  expect(run.mock.calls[2]?.[0].messages.at(-1).content).toContain(REMINDER)
  expect(reply.completedAt).toBeDefined()
  expect(reply.reply).toBe('Checked Pools')
})

it('leaves a comment open when the harness ends without checking its edit', async () => {
  const comment: ElementComment = {
    id: 'check-comment',
    canvasId,
    frameId: notesId,
    snippet: '',
    from: 'Ann',
    fromUserId: OWNER,
    text: 'Rename Lanes to Pools',
    at: 100,
    forAgent: true,
  }
  actions.setComments(canvasId, [comment])
  mocks.pickRunner.mockResolvedValue({
    provider: 'claude-local',
    label: 'Mock',
    userId: OWNER,
    async runHarness(req: LocalHarnessRequest) {
      await req.execute(editNotes())
      return { success: true, text: 'Done' }
    },
  })
  resident.onFeedback(canvasId)
  await vi.waitFor(() => expect(comment.resolvedAt ?? comment.failedAt).toBeDefined())
  expect(comment.resolvedAt).toBeUndefined()
  expect(comment.failureReason).toMatch(/could not verify/)
})

it('restores a feedback conversation without crossing task or requester boundaries', async () => {
  const otherCanvas = store.createCanvas('Other', OWNER)
  const outside = actions.createFrame(
    otherCanvas.id,
    { name: 'Elsewhere', width: 300, height: 100, html: page('Private'), x: 0, y: 0 },
    actor(),
  )!
  actions.setGuideline(canvasId, 'Brand', 'Private design rules', actor())
  store.getCanvas(canvasId)!.decisionCaptureEnabled = false
  const { task, reply } = replyToCard('original', 'Which heading?', 'What about that color on https://example.com?')
  task.frameIds = [notesId, 'deleted', outside.id, hoursId]
  task.attachments = [hoursId]
  task.scope = { frameId: notesId, selector: '#old-selection' }
  const earlier = {
    ...reply,
    id: 'earlier',
    text: 'Why?',
    at: 5,
    deliveredAt: 6,
    completedAt: 7,
    reply: 'It stands out.',
  }
  actions.hydrateLogs({
    tasks: new Map([[canvasId, [task]]]),
    feedback: new Map([
      [
        canvasId,
        [
          reply,
          earlier,
          { ...earlier, id: 'other', taskId: 'other', reply: 'Another task' },
          { ...earlier, id: 'private', fromUserId: 'bob', reply: 'Another author' },
          { ...earlier, id: 'failed', failedAt: 8, reply: 'Failed' },
        ],
      ],
    ]),
    decisions: new Map(),
    proposals: new Map(),
  })
  const run = vi.fn(async (_req: AgentTurnRequest) => ({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'Good contrast.' }],
  }))
  mocks.pickRunner.mockResolvedValue({ provider: 'anthropic-key', label: 'Mock', userId: OWNER, run })
  resident.onFeedback(canvasId)
  await vi.waitFor(async () =>
    expect((await actions.feedback(canvasId)).find((f) => f.id === reply.id)?.completedAt).toBeDefined(),
  )
  const request = run.mock.calls[0]![0]
  expect(request.messages.map((m) => m.content)).toEqual([
    task.status,
    [{ type: 'text', text: task.reply }],
    earlier.text,
    [{ type: 'text', text: earlier.reply }],
    expect.stringContaining(reply.text),
  ])
  const prompt = String(request.messages.at(-1)?.content)
  expect(prompt.startsWith(reply.text)).toBe(true)
  expect(prompt).not.toContain(task.status)
  expect(prompt).not.toContain(earlier.text)
  expect(prompt).toContain(notesId)
  expect(prompt).toContain('Notes')
  for (const hidden of ['deleted', outside.id, hoursId, '#old-selection', 'Private design rules', 'Lanes'])
    expect(prompt).not.toContain(hidden)
  expect(prompt).toContain('list_guidelines')
  expect(prompt).toContain('Decision capture is off')
  expect(prompt).toContain('view_website')
  expect(prompt.match(/https:\/\/example\.com/g)).toHaveLength(1)
})

it.each(['external harness', 'mixed Orbit queue', 'missing answer'])(
  'keeps the task topic with each reply in a standalone kickoff (%s)',
  async (scenario) => {
    const first = replyToCard('first', 'Typography', 'Make it quieter')
    if (scenario === 'missing answer') delete first.task.reply
    const requests = [first]
    // A long queue must outlive the 24-attempt backstop for one stuck item.
    if (scenario === 'mixed Orbit queue')
      for (let i = 1; i <= 24; i++) requests.push(replyToCard(String(i), `Logo ${i}`, `Adjust version [${i}]`))
    const feedback = requests.map(({ reply }) => reply)
    actions.hydrateLogs({
      tasks: new Map([[canvasId, requests.map(({ task }) => task)]]),
      feedback: new Map([[canvasId, feedback]]),
      decisions: new Map(),
      proposals: new Map(),
    })
    const external = vi.fn(async (_req: LocalHarnessRequest) => ({ success: true, text: 'Done' }))
    const run = vi.fn(async (_req: AgentTurnRequest) => ({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Done' }],
    }))
    const harness = scenario === 'external harness'
    mocks.pickRunner.mockResolvedValue({
      label: 'Mock',
      userId: OWNER,
      ...(harness ? { provider: 'claude-local', runHarness: external } : { provider: 'anthropic-key', run }),
    })
    resident.onFeedback(canvasId)
    await vi.waitFor(() => expect(feedback.every((item) => item.completedAt)).toBe(true))
    expect(harness ? external : run).toHaveBeenCalledTimes(requests.length)
    for (const [index, { task, reply }] of requests.entries()) {
      if (scenario === 'mixed Orbit queue') {
        const messages = run.mock.calls[index]![0].messages
        expect(messages[0]?.content).toBe(task.status)
        expect(messages.at(-1)?.content).toContain(reply.text)
        for (const other of feedback) if (other !== reply) expect(JSON.stringify(messages)).not.toContain(other.text)
      } else {
        const prompt = harness ? external.mock.calls[0]![0].prompt : run.mock.calls[0]![0].messages[0]!.content
        expect(prompt).toContain(`(about the work "${task.status}"): "${reply.text}"`)
        if (task.reply) expect(prompt).not.toContain(task.reply)
        expect(prompt).not.toContain(notesId)
      }
    }
  },
)

it('delivers native image output under the shared limit without granting screenshot verification', async () => {
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { runAgent } = await import('../packages/orbit/index.ts')
  const state = runState()
  const mode = toolRegistry({ runTools: [], runState: state, canvasId, execute: vi.fn() }, undefined, true).codeMode!
  const run = await runAgent({
    prompt: 'go',
    maxTurns: 1,
    codeMode: { ...mode, runtime: 'codex' },
    async model() {
      const code = 'for (let i=0;i<13;i++) image("data:image/png;base64,AAAA")'
      return { stop_reason: 'tool_use', content: [call('code_mode', { code })] }
    },
  })
  const output = JSON.stringify(run.history.messages.at(-1))
  expect(output.match(/"data":"AAAA"/g)).toHaveLength(12)
  expect(output).toContain('could not attach the image')
  expect(state.verifiedFrames.size).toBe(0)
  const scope = mode.begin()
  expect(scope.media?.('image', 'https://example.com/image.png')).toBe(false)
  expect(scope.media?.('audio', 'data:audio/wav;base64,AAAA')).toBe(false)
})

it('enforces the same live canvas grant for harness calls and sandbox calls', async () => {
  const { bindCanvasTools } = await import('../server/resident/execTool.ts')
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { canEditCanvas } = await import('../server/access.ts')
  const tools = resident.RESIDENT_TOOLS.filter((t) => t.name === 'edit_frame_html')
  const state = runState()
  const execute = bindCanvasTools({
    tools,
    canvasId,
    actor: actor(),
    runState: state,
    allowed: () => canEditCanvas(OWNER, { id: canvasId }),
    canceled: () => false,
  })
  const script = toolRegistry(
    { runTools: tools, execute, runState: state, canvasId },
    undefined,
    true,
  ).codeMode!.begin()
  expect((await execute(call('delete_frame', { frame_id: hoursId }))).is_error).toBe(true)
  expect((await execute(editNotes())).is_error).toBeUndefined()
  store.getCanvas(canvasId)!.ownerId = 'other'
  const edit = call('edit_frame_html', { frame_id: notesId, old_str: 'Pools', new_str: 'Changed' })
  expect((await execute(edit)).is_error).toBe(true)
  await expect(script.execute(edit.name, edit.input, new AbortController().signal)).rejects.toThrow('editor access')
  expect(store.getFrame(notesId)?.html).toContain('Pools')
})

it('shares page changes and frame deletion while keeping writes on the assigned canvas', async () => {
  const state = runState()
  await exec(state, 'set_page_background', { color: '#123456' })
  expect(store.getCanvas(canvasId)?.pages?.[0]?.background).toBe('#123456')
  const other = store.createCanvas('other', OWNER)
  const denied = await resident.execTool(call('delete_frame', { frame_id: notesId }), other.id, actor(), state)
  expect(denied.is_error).toBe(true)
  await exec(state, 'edit_frame_html', { frame_id: notesId, old_str: 'Lanes', new_str: 'Pools' })
  await exec(state, 'delete_frame', { frame_id: notesId })
  expect(store.getFrame(notesId)).toBeUndefined()
  expect(pending(state)).toEqual([])
})

it('limits ad comparisons to current designs, even if a component was checked last', async () => {
  const { default: sharp } = await import('sharp')
  const jpeg = await sharp({ create: { width: 390, height: 844, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer()
  vi.mocked(screenshot.renderFrame).mockResolvedValue(jpeg)
  const state = resident.newRunState({
    vision: true,
    designProofs: new Map(),
    mutatedFrames: new Set([poolId, bookedId, notesId, hoursId, mainFrameId]),
    sourceFrames: new Set([poolId]),
  })
  for (const id of [poolId, bookedId, notesId, hoursId]) await exec(state, 'screenshot_frame', { frame_id: id })
  const stale = store.getFrame(bookedId)!
  stale.updatedAt++
  const last = await exec(state, 'screenshot_frame', { frame_id: mainFrameId })
  const review = last.split('Frame comparison: ')[1]
  expect(review).toContain(notesId)
  expect(review).toContain(hoursId)
  for (const id of [mainFrameId, poolId, bookedId]) expect(review).not.toContain(id)
  expect(await exec(state, 'screenshot_frame', { frame_id: notesId })).not.toContain('Frame comparison:')
})

it('only sends an editor-checked preview of a public import from this run to the image provider', async () => {
  const files = await import('../server/canvasFiles.ts')
  const assets = await import('../server/assets.ts')
  const gen = await import('../server/imageGen.ts')
  const preview = vi.spyOn(files, 'previewImage').mockResolvedValue(Buffer.from('stripped photo'))
  const generate = vi.spyOn(gen, 'generateImage').mockRejectedValue(new Error('stub stopped here'))
  vi.spyOn(assets, 'fetchRemote').mockResolvedValue(Buffer.from('photo'))
  vi.spyOn(assets, 'createAsset').mockResolvedValue({ id: 'jar', size: 5, mime: 'image/jpeg', ext: 'jpg' })
  const state = resident.newRunState({ requesterId: OWNER })
  const source = JSON.parse(await exec(state, 'upload_asset', { source_url: 'https://example.org/jar.jpg' }))
  expect(source.asset_id).toBe('jar')
  const request = call('generate_image', { prompt: 'breakfast', reference_asset_id: source.asset_id })
  const rejected = await resident.execTool(request, canvasId, actor(), resident.newRunState({ requesterId: OWNER }))
  expect(rejected.is_error).toBe(true)
  expect(preview).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
  await resident.execTool(request, canvasId, actor(), state)
  expect(preview).toHaveBeenCalledWith({ canvasId, userId: OWNER, scope: 'canvas', picker: true }, 'jar')
  expect(generate).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({ referenceWebp: Buffer.from('stripped photo') }),
  )
})

it('shows a bounded upload preview in the same response without reading the file again', async () => {
  const { default: sharp } = await import('sharp')
  const state = resident.newRunState({ requesterId: OWNER, vision: true })
  const asset = await import('../server/assets.ts')
  const bytes = await sharp({ create: { width: 840, height: 600, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
  const download = vi.spyOn(asset, 'fetchRemote').mockResolvedValue(bytes)
  vi.spyOn(asset, 'createAsset').mockResolvedValue({ id: 'hero', size: bytes.length, mime: 'image/png', ext: 'png' })
  const request = call('upload_asset', { source_url: 'https://example.org/hero.png' })
  const result = await resident.execTool(request, canvasId, actor(), state)
  const first = Array.isArray(result.content) && result.content[0]
  if (!first || first.type !== 'image' || first.source.type !== 'base64') throw new Error('No preview')
  expect(await sharp(Buffer.from(first.source.data, 'base64')).metadata()).toMatchObject({ width: 420, height: 300 })
  expect(text(result)).toContain('/a/hero.png')
  expect(download).toHaveBeenCalledOnce()
  state.vision = false
  expect(JSON.parse(await exec(state, request.name, request.input as Record<string, unknown>)).asset_id).toBe('hero')
})

it('exports an image and uploads a remote asset as the requester with the canvas upload cap', async () => {
  const state = resident.newRunState({ requesterId: OWNER, vision: true })
  const asset = await import('../server/assets.ts')
  const download = vi.spyOn(asset, 'fetchRemote').mockResolvedValue(Buffer.from('image'))
  const save = vi.spyOn(asset, 'createAsset').mockResolvedValue({ id: 'hero', size: 5, mime: 'image/png', ext: 'png' })
  const result = JSON.parse(await exec(state, 'upload_asset', { source_url: 'https://example.org/hero.png' }))
  expect(result.url).toMatch(/\/a\/hero.png$/)
  expect(download).toHaveBeenCalledWith('https://example.org/hero.png', expect.any(Number))
  expect(save).toHaveBeenCalledWith(
    expect.any(Buffer),
    expect.objectContaining({ canvasId, ownerId: OWNER }),
    expect.objectContaining({ bytes: expect.any(Number) }),
  )
  const exported = JSON.parse(
    await exec(state, 'export_frame', { frame_id: notesId, format: 'jpg', quality: 80, scale: 1 }),
  )
  expect(exported.image_url).toContain(`/i/${notesId}.jpg?scale=1&quality=80`)
  expect(exported.width).toBe(390)
  const ticket = await resident.execTool(call('upload_asset', { local_file: true }), canvasId, actor(), state)
  expect(ticket.is_error).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)
})

it('uses only the requester for account and workspace files in direct and scripted calls', async () => {
  const files = await import('../server/canvasFiles.ts')
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const list = vi.spyOn(files, 'listFiles').mockResolvedValue({ files: [], next_offset: null })
  const read = vi.spyOn(files, 'readFile').mockResolvedValue({ encoding: 'utf8', data: '<svg/>', next_offset: null })
  const copy = vi.spyOn(files, 'copyImageToCanvas').mockResolvedValue({ id: 'placed', url: '/a/placed.svg' })
  const state = resident.newRunState({ requesterId: 'requester', payerId: 'payer' })
  const mode = toolRegistry(
    {
      runTools: resident.RESIDENT_TOOLS,
      execute: (block) => resident.execTool(block, canvasId, actor(), state),
      runState: state,
      canvasId,
    },
    undefined,
    true,
  ).codeMode!.begin()
  const signal = new AbortController().signal
  await exec(state, 'list_files', { scope: 'account', user_id: OWNER, canvas_id: 'other' })
  expect(list).toHaveBeenCalledWith({ canvasId, userId: 'requester', scope: 'account' }, undefined)
  const access = { canvasId, userId: 'requester', scope: 'workspace' }
  await mode.execute('read_file', { scope: 'workspace', id: 'logo', workspace_id: 'other' }, signal)
  expect(read).toHaveBeenCalledWith(access, 'logo', undefined)
  expect(await mode.execute('copy_image_to_canvas', { scope: 'workspace', id: 'logo' }, signal)).toMatchObject({
    url: '/a/placed.svg',
  })
  expect(copy).toHaveBeenCalledWith(access, 'logo', actor().name)
})

it('does not open personal files using a billing account or an automation owner', async () => {
  for (const options of [{ payerId: OWNER }, { automated: true, requesterId: OWNER }]) {
    const state = resident.newRunState(options)
    for (const name of ['list_files', 'read_file', 'copy_image_to_canvas']) {
      const result = await resident.execTool(call(name, { scope: 'account', id: 'secret' }), canvasId, actor(), state)
      expect(result.is_error).toBe(true)
      expect(text(result)).toContain('signed-in requester')
    }
  }
})

it('checks the revision on both direct and staged replacements after a human save', async () => {
  const state = runState()
  const frame = store.getFrame(notesId)!
  const if_updated_at = new Date(frame.updatedAt).toISOString()
  const draft = page('<h1>New title for this creative direction</h1>')
  expect(await exec(state, 'get_frame_html', { frame_id: notesId })).toContain(if_updated_at)
  await exec(state, 'begin_frame_rewrite', { frame_id: notesId })
  await exec(state, 'append_frame_rewrite', { frame_id: notesId, chunk: draft })
  const current = page('<h1>Hand edit</h1>')
  actions.updateFrame(notesId, { html: current }, actions.resolveActor({ name: 'Ann', kind: 'user' }))
  for (const block of [
    call('set_frame_html', { frame_id: notesId, html: draft, if_updated_at }),
    call('commit_frame_rewrite', { frame_id: notesId }),
  ]) {
    const result = await resident.execTool(block, canvasId, actor(), state)
    expect(result.is_error).toBe(true)
    expect(text(result)).toContain('changed')
    expect(frame.html).toBe(current)
  }
  expect(state.mutatedFrames.size).toBe(0)
  expect(state.rewriteDrafts.get(notesId)?.html).toBe(draft)
  await exec(state, 'set_frame_html', {
    frame_id: notesId,
    html: draft,
    if_updated_at: new Date(frame.updatedAt).toISOString(),
  })
  expect(frame.html).toBe(draft)
})

it('discovery previews are direct reads, never a substitute for checking a changed design', async () => {
  const state = runState()
  await exec(state, 'edit_frame_html', { frame_id: notesId, old_str: 'Lanes', new_str: 'Pools' })
  const args = { query: 'Notes', previews: true }
  const { default: sharp } = await import('sharp')
  const render = vi.spyOn(await import('../server/thumbs.ts'), 'render').mockImplementation(() =>
    sharp({ create: { width: 160, height: 80, channels: 3, background: 'red' } })
      .png()
      .toBuffer(),
  )
  const blind = await resident.execTool(call('list_frames', args), canvasId, actor(), runState(false))
  expect(blind.is_error).toBe(true)
  expect(render).not.toHaveBeenCalled()
  const result = await resident.execTool(call('list_frames', args), canvasId, actor(), state)
  expect(result.content).toMatchObject([
    { type: 'text', text: expect.stringContaining(notesId) },
    { type: 'image', source: { media_type: 'image/jpeg' } },
  ])
  expect(render).toHaveBeenCalledTimes(1)
  expect(pending(state)).toHaveLength(1)
})

const hostTest = it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)
async function enableHost(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { stubEnv, unstubAllEnvs } = await import('./envStub.ts')
  const root = await mkdtemp(join(tmpdir(), 'orbit-owner-'))
  onTestFinished(async () => {
    unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  stubEnv('TONDO_ORBIT_HOST_DIR', root)
  stubEnv('TONDO_ORBIT_HOST_USER_ID', OWNER)

  return root
}

hostTest(
  'discovers and combines workspace, canvas and pixel results in one native program',
  async ({ onTestFinished }) => {
    await enableHost(onTestFinished)
    const { stubEnv } = await import('./envStub.ts')
    stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
    const { default: sharp } = await import('sharp')
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } })
      .png()
      .toBuffer()
    vi.spyOn(await import('../server/canvasFiles.ts'), 'readFileBytes').mockResolvedValue({
      file: {
        id: 'sample',
        ext: 'png',
        canvasId,
        mime: 'image/png',
        size: png.length,
        createdAt: 1,
        description: null,
      },
      bytes: png,
    })
    const code = `
    const signature = ALL_TOOLS.filter(t=>t.name==="screenshot_frame")
    const found = ALL_TOOLS.filter(t=>t.name==="workspace_exec")
    const command = await tools.workspace_exec({command:"printf Orbit"})
    await tools.workspace_download({scope:"account",id:"sample",path:"sample.png"})
    const image = await tools.workspace_image({path:"sample.png"})
    await tools.workspace_write({path:"index.html",text:${JSON.stringify(page('<main>Saved from disk</main>'))}})
    const {id} = await tools.workspace_create_frame({path:"index.html",name:"Draft",width:400,height:300})
    const caption = await tools.screenshot_frame({frame_id:id})
    text({id,caption,image,command,signature,found,restricted:ALL_TOOLS.filter(t=>["finish_without_changes","import_webpage","generate_image","set_frame_approval"].includes(t.name))})
  `
    const requests: AgentTurnRequest[] = []
    const run = async (req: AgentTurnRequest) => {
      requests.push(req)
      return requests.length === 1
        ? { stop_reason: 'tool_use', content: [call('code_mode', { code })] }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Finished.' }] }
    }
    mocks.pickRunner.mockResolvedValue({
      provider: 'chatgpt',
      userId: OWNER,
      label: 'Fake',
      run,
      capabilities: async () => ({ toolMode: 'code_mode_only' }),
    })
    const input = { title: 'Create from a local document', userId: OWNER }
    const plan = await actions.planSubmission(canvasId, 'Ann', input)
    if (plan?.action !== 'queue') throw Error('Expected card')
    const { card } = (await actions.startSubmission(canvasId, 'Ann', input, plan, OWNER))!
    await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
    const tools = requests[0]!.tools
    const names = tools.map((t) => t.name)
    expect(names).not.toContain('workspace_exec')
    expect(names).not.toContain('get_canvas')
    expect(names).toContain('finish_without_changes')
    const script = tools.find((t) => t.name === 'code_mode')?.description
    expect(script).toContain('workspace_exec(args:')
    expect(script).toContain('append_frame_html(args:')
    expect(script).not.toContain('finish_without_changes(args:')
    const result = requests[1]!.messages.at(-1)!.content
    if (!Array.isArray(result) || result[0]?.type !== 'tool_result') throw Error('Missing results')
    const parts = result[0].content
    if (!Array.isArray(parts) || parts[0]?.type !== 'text') throw Error(String(parts))
    const data = JSON.parse(parts[0].text.split('Output:\n')[1]!.split('\n')[0]!)
    expect(data.command.output).toContain('Orbit')
    expect(data.signature[0].name).toBe('screenshot_frame')
    expect(data.signature[0].signature).toContain('frame_id')
    expect(data.found[0].name).toBe('workspace_exec')
    expect(data.restricted).toEqual([])
    expect(data.caption).toContain(data.id)
    expect(data.image).toBe('sample.png')
    expect(store.getFrame(data.id)?.html).toContain('Saved from disk')
    const images = parts.filter((b) => b.type === 'image')
    expect(images).toHaveLength(2)
    expect(images[1]).toMatchObject({ source: { data: Buffer.from('image').toString('base64') } })
    expect(parts[0].text).not.toContain(Buffer.from('image').toString('base64'))
    expect(card.failureReason).toBeUndefined()
    expect(requests).toHaveLength(2)
  },
)

hostTest.for([false, true])(
  'stops a running host command when the card is stopped (scripted: %s)',
  { timeout: 10000 },
  async (scripted, { onTestFinished }) => {
    const root = await enableHost(onTestFinished)
    const { stubEnv } = await import('./envStub.ts')
    stubEnv('TONDO_ORBIT_CODE_MODE', String(scripted))
    const { readFile, readdir } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const run = vi.fn(async () => ({
      stop_reason: 'tool_use',
      content: [
        scripted
          ? call('code_mode', {
              code: `
          const p=await tools.workspace_exec({ command: 'echo $$ > pid; exec sleep 60', wait_ms: 1 })
          await tools.workspace_process({id:p.id, wait_ms:30000})
          await tools.workspace_exec({command:'touch unsafe'})
        `,
            })
          : call('workspace_exec', { command: 'echo $$ > pid; exec sleep 60', wait_ms: 30000 }),
      ],
    }))
    mocks.pickRunner.mockResolvedValue({ provider: 'chatgpt', userId: OWNER, label: 'Fake', run })
    const input = { title: 'Start a command', userId: OWNER }
    const plan = await actions.planSubmission(canvasId, 'Ann', input)
    if (plan?.action !== 'queue') throw new Error('expected new card')
    const started = await actions.startSubmission(canvasId, 'Ann', input, plan, OWNER)
    const pid = await vi.waitFor(
      async () => {
        const [folder] = await readdir(root)
        const pid = Number(await readFile(join(root, folder!, 'pid'), 'utf8'))
        expect(pid).toBeGreaterThan(1)
        return pid
      },
      { timeout: 3000 },
    )
    await actions.stopCard(canvasId, started!.card.id, 'Ann')
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), { timeout: 2000 })
    const [folder] = await readdir(root)
    expect(await readdir(join(root, folder!))).not.toContain('unsafe')
    expect(started!.card.failureReason).toBe('Stopped by Ann.')
    expect(run).toHaveBeenCalledTimes(1)
  },
)

hostTest(
  'uses the owner workspace through native Orbit, imports HTML through the verification gate and reuses the directory on reply',
  async ({ onTestFinished }) => {
    await enableHost(onTestFinished)
    const { stubEnv } = await import('./envStub.ts')
    stubEnv('TONDO_ORBIT_CODE_MODE', 'true')
    const fontLibrary = await import('../server/canvasFontUpload.ts')
    const addFont = vi.spyOn(fontLibrary, 'addCanvasFont').mockRejectedValue(new Error('Invalid font file'))
    const files = await import('../server/canvasFiles.ts')
    const assets = await import('../server/assets.ts')
    const bytes = Buffer.from([0, 0xff, 0x80, 0x20])
    const download = vi.spyOn(files, 'readFileBytes').mockResolvedValue({
      file: {
        id: 'logo',
        ext: 'png',
        canvasId,
        size: bytes.length,
        mime: 'image/png',
        createdAt: 1,
        description: null,
      },
      bytes,
    })
    const upload = vi
      .spyOn(assets, 'createAsset')
      .mockResolvedValue({ id: 'logo-copy', size: bytes.length, mime: 'image/png', ext: 'png' })
    const responses: AgentTurnRequest[] = []
    const html = page('<main>Saved from disk</main>' + ' '.repeat(13000))
    const batches = [
      [
        call('workspace_download', { scope: 'account', id: 'logo', path: 'input.png' }),
        call('workspace_exec', { command: 'cp input.png output.png' }),
        call('workspace_upload', { path: 'output.png', kind: 'font' }),
        call('workspace_exec', { command: 'echo missing; exit 1' }),
        call('workspace_upload', { path: 'output.png' }),
        call('workspace_get_frame', { path: 'source.html', frame_id: notesId }),
        call('workspace_write', { path: 'draft.html', text: html }),
        call('code_mode', {
          code: 'text(JSON.stringify(await tools.get_canvas({})).includes(' + JSON.stringify(notesId) + '))',
        }),
      ],
      [
        call('workspace_set_frame_html', {
          frame_id: notesId,
          path: 'draft.html',
        }),
      ],
      [],
      [shot(notesId)],
      [
        call('workspace_set_frame_html', {
          frame_id: notesId,
          path: 'missing.html',
        }),
      ],
      [],
      [call('workspace_set_frame_html', { frame_id: notesId, path: 'draft.html' })],
      [shot(notesId)],
      [],
      [call('workspace_read', { path: 'source.html' })],
      [],
    ]
    const run = async (req: AgentTurnRequest) => {
      responses.push(req)
      const batch = batches.shift()
      const edit = batch?.find((block) => block.name === 'workspace_set_frame_html')
      if (edit)
        Object.assign(edit.input as object, {
          if_updated_at: new Date(store.getFrame(notesId)!.updatedAt).toISOString(),
        })
      return batch?.length
        ? { stop_reason: 'tool_use', content: batch }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Finished.' }] }
    }
    const capabilities = vi.fn(async () => ({
      webSearch: 'text',
      toolMode: undefined,
      contextWindow: 100000,
      modelInstructions: 'Host profile',
    }))
    mocks.pickRunner.mockResolvedValue({ provider: 'chatgpt', userId: OWNER, label: 'Fake', run, capabilities })
    const input = { title: 'Update notes', userId: OWNER }
    const plan = await actions.planSubmission(canvasId, 'Ann', input)
    if (!plan || plan.action !== 'queue') throw new Error('expected new card')
    const started = await actions.startSubmission(canvasId, 'Ann', input, plan, OWNER)
    const card = started!.card
    await vi.waitFor(() => expect(card.endedAt ?? card.failedAt).toBeDefined(), { timeout: 5000 })
    expect(card.failureReason).toBeUndefined()
    expect(capabilities).toHaveBeenCalledOnce()
    expect(responses[0]?.webSearch).toBe('text')
    expect(responses.every((req) => req.modelInstructions === 'Host profile')).toBe(true)
    expect(responses[0]?.system[0]?.text).toContain('workspace tools')
    const catalog = responses[0]!.tools
    expect(catalog.some((t) => t.name === 'get_tokens')).toBe(false)
    const script = catalog.find((t) => t.name === 'code_mode')?.description
    expect(script).toContain('get_tokens')
    expect(script).toContain('get_markup_guide')
    expect(script).toContain('workspace_exec')
    expect(catalog.map((t) => t.name)).toEqual(
      expect.arrayContaining(['screenshot_frame', 'create_frame', 'workspace_exec']),
    )
    expect(addFont).toHaveBeenCalledWith(canvasId, expect.objectContaining({ id: OWNER }), bytes, 'output.png')
    const results = responses[1]!.messages.at(-1)!.content
    if (!Array.isArray(results)) throw new Error('Missing tool results')
    expect(results.at(-1)).toMatchObject({ content: expect.stringMatching(/Output:\ntrue$/) })
    expect(results[2]).toMatchObject({ is_error: true, content: 'Invalid font file' })
    expect(results[3]).not.toHaveProperty('is_error')
    expect(results[3]).toMatchObject({ content: expect.stringContaining('"exitCode":1') })
    expect(store.getFrame(notesId)?.html).toContain('Saved from disk')
    expect(responses[3]?.messages.at(-1)?.content).toContain(REMINDER)
    expect(responses[6]?.messages.at(-1)?.content).toContain('Failed edits')
    expect(download).toHaveBeenCalledWith({ userId: OWNER, canvasId, scope: 'account' }, 'logo')
    expect(upload).toHaveBeenCalledWith(bytes, expect.objectContaining({ canvasId, ownerId: OWNER }), expect.anything())
    const feedback = await actions.addTaskFeedback(canvasId, card.id, 'Ann', 'What did the original say?', OWNER)
    await vi.waitFor(() => expect(feedback?.completedAt ?? feedback?.failedAt).toBeDefined(), { timeout: 5000 })
    expect(feedback?.failureReason).toBeUndefined()
    expect(JSON.stringify(responses.at(-1)?.messages.at(-1)?.content)).toContain('Lanes')
    expect(batches).toHaveLength(0)
  },
)

it('resumes a managed CLI with accepted conversation and current frames only at user authority', async () => {
  const { task, reply } = replyToCard('cloud', 'Choose a headline', 'Use that one')
  const earlier = {
    ...reply,
    id: 'previous',
    at: 10,
    deliveredAt: 12,
    completedAt: 20,
    text: 'Which color?',
    reply: 'Indigo',
  }
  actions.hydrateLogs({
    tasks: new Map([[canvasId, [task]]]),
    feedback: new Map([
      [
        canvasId,
        [
          reply,
          earlier,
          { ...earlier, id: 'other', fromUserId: 'different', reply: 'Another account' },
          { ...earlier, id: 'bad', failedAt: 15, reply: 'Unaccepted output' },
          { ...earlier, id: 'elsewhere', runner: { provider: 'chatgpt' as const }, reply: 'Different provider' },
        ],
      ],
    ]),
    decisions: new Map(),
    proposals: new Map(),
  })
  const runHarness = vi.fn(async (_req: LocalHarnessRequest) => ({ success: true, text: 'Ready' }))
  mocks.pickRunner.mockResolvedValue({ provider: 'codex-cloud', label: 'Managed Codex', userId: OWNER, runHarness })
  resident.onFeedback(canvasId)
  await vi.waitFor(() => expect(runHarness).toHaveBeenCalledOnce())
  const req = runHarness.mock.calls[0]![0]
  for (const text of [task.status, task.reply!, earlier.text, earlier.reply, reply.text, notesId]) {
    expect(req.prompt).toContain(text)
    expect(req.system).not.toContain(text)
  }
  expect(req.prompt.split(task.status)).toHaveLength(2)
  for (const text of ['Another account', 'Unaccepted output', 'Different provider'])
    expect(req.prompt).not.toContain(text)
})

it('streams sections through the live canvas and requires completion and a fresh review', async () => {
  const state = runState()
  const created = await exec(state, 'create_frame', { name: 'Live', width: 400, height: 300, html: '' })
  const frame_id = created.match(/created frame (\S+)/)?.[1]
  if (!frame_id) throw new Error(created)
  expect(state.failedFrameWrites.has(frame_id)).toBe(true)
  await exec(state, 'append_frame_html', { frame_id, html_chunk: '<html><body><h1>First</h1>', start: true })
  expect(store.getFrame(frame_id)?.html).toContain('First')
  expect(state.failedFrameWrites.has(frame_id)).toBe(true)
  await exec(state, 'append_frame_html', { frame_id, html_chunk: '<p>Last</p></body></html>', done: true })
  expect(store.getFrame(frame_id)?.html).toMatch(/First.*Last/s)
  expect(state.failedFrameWrites.size).toBe(0)
  expect(pending(state)).toEqual([{ frameIds: [frame_id] }])
  expect(await exec(state, 'screenshot_frame', { frame_id })).toContain(ALL_CHECKED)
  const late = await resident.execTool(
    call('append_frame_html', { frame_id, html_chunk: 'again', done: true }),
    canvasId,
    actor(),
    state,
  )
  expect(late.is_error).toBe(true)
  expect(store.getFrame(frame_id)?.html).not.toContain('again')
})

it('stops a live append when a user changes the frame between chunks', async () => {
  const state = runState()
  await exec(state, 'append_frame_html', { frame_id: notesId, html_chunk: '<html><body>First', start: true })
  const replacement = page('<main>Edited by Ann</main>')
  actions.updateFrame(notesId, { html: replacement }, actions.resolveActor({ name: 'Ann', kind: 'user' }))
  const result = await resident.execTool(
    call('append_frame_html', { frame_id: notesId, html_chunk: 'Second</body></html>', done: true }),
    canvasId,
    actor(),
    state,
  )
  expect(result.is_error).toBe(true)
  expect(store.getFrame(notesId)?.html).toBe(replacement)
})

it('distinguishes screenshot checks from playback and expires the entire path after a later edit', async () => {
  const { prototypeEvidence } = await import('../server/resident/runState.ts')
  const { renderStamp } = await import('../server/styleVersion.ts')
  const state = runState()
  const from = store.getFrame(notesId)!,
    to = store.getFrame(hoursId)!
  from.html = '<button data-tondo-on="click" data-tondo-action="navigate:' + hoursId + '">Go</button>'
  state.mutatedFrames.add(notesId)
  state.verifiedFrames.add(notesId)
  expect(prototypeEvidence(state)).toEqual({ needsPlayback: true, checked: 0 })
  state.playedFlows = [
    new Map([
      [notesId, renderStamp(from)],
      [hoursId, renderStamp(to)],
    ]),
  ]
  expect(prototypeEvidence(state)).toEqual({ needsPlayback: false, checked: 1 })
  to.updatedAt++
  expect(prototypeEvidence(state)).toEqual({ needsPlayback: true, checked: 0 })
})

it('records rejected tool calls with the failing stage and step, without saving private arguments', async () => {
  const { beginAttempt, recentAttempts } = await import('../server/orbit/diagnostics.ts')
  const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
  const { checkedInput } = await import('../server/resident/toolSchemas.ts')
  const state = runState()
  const trace = (state.trace = beginAttempt('chatgpt'))
  const runTools = resident.RESIDENT_TOOLS.filter((t) => t.name === 'test_prototype')
  const registry = toolRegistry(
    { canvasId, runTools, runState: state, execute: (block) => resident.execTool(block, canvasId, actor(), state) },
    undefined,
    true,
  )
  const signal = new AbortController().signal
  const step = { action: 'expect', frame_id: notesId, selector: '#private-selector', value: 'private text' }
  expect(checkedInput('test_prototype', { steps: Array(64).fill(step) }).ok).toBe(true)
  const check = (steps: unknown[]) => registry.execute(call('test_prototype', { steps }), signal)
  await check(Array(65).fill(step))
  await check([step, { ...step, action: 'private-invalid-action' }])
  await check([{ ...step, action: 'click' }])
  await check([{ ...step, action: 'fill', value: undefined }, step])
  const script = registry.codeMode!.begin({
    code: '// secret\nconst privateIdentifier = ["api_key"]; for(const name of privateIdentifier) await tools.test_prototype({steps})',
  })
  await expect(
    script.execute('test_prototype', { steps: [step, { ...step, frame_id: 'private-missing' }] }, signal),
  ).rejects.toThrow('Unknown prototype frame')
  const events = recentAttempts().find((a) => a.id === trace.id)!.events
  const starts = events.filter((e) => e.phase === 'tool-start')
  const results = events.filter((e) => e.phase === 'tool')
  expect(results.map((e) => e.call)).toEqual(starts.map((e) => e.call))
  expect(results.map((e) => e.failure)).toMatchObject([
    { stage: 'validation', code: 'too_big', field: 'steps', limit: 64 },
    { stage: 'validation', code: 'invalid_value', step: 2, field: 'action' },
    { stage: 'expect', step: 1 },
    { stage: 'fill', step: 1 },
    { stage: 'frame', step: 2 },
  ])
  const parent = events.find((e) => e.phase === 'script-start')!
  expect(parent.outline).toContain('tools . test_prototype')
  expect(starts.at(-1)).toMatchObject({
    script: parent.script,
    source: 'script',
    arguments: {
      steps: {
        items: 2,
        actions: [
          { action: 'expect', frame: 1 },
          { action: 'expect', frame: 2 },
        ],
      },
    },
  })
  expect(JSON.stringify(events)).not.toMatch(/private|secret|api_key/)
  expect(JSON.stringify(events)).not.toContain(notesId)
})

it('only advertises available file sources without mutating other runs', async () => {
  const { toolsForRun } = await import('../server/resident/toolSchemas.ts')
  for (const scope of ['account', 'canvas', 'workspace'] as const) {
    const files = toolsForRun(false, false, scope).filter((t) =>
      ['list_files', 'read_file', 'copy_image_to_canvas'].includes(t.name),
    )
    expect(files).toHaveLength(scope === 'canvas' ? 2 : 3)
    const scopes =
      scope === 'workspace'
        ? ['canvas', 'account', 'workspace']
        : scope === 'account'
          ? ['canvas', 'account']
          : ['canvas']
    for (const t of files) {
      expect(t.input_schema.properties).toMatchObject({
        scope: { enum: t.name === 'copy_image_to_canvas' ? scopes.slice(1) : scopes },
      })
      if (scope !== 'workspace') expect(JSON.stringify(t)).not.toContain('workspace')
      if (scope === 'canvas') expect(JSON.stringify(t)).not.toContain('account')
    }
  }
})
