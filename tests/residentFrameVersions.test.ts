import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTask, FrameVersion, TaskFeedback } from '../shared/types.ts'

/* versions live in Postgres: here, in a list the tests read back. The rest of persistence is
   not under test. */
const filed: FrameVersion[] = []
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveCanvas: () => {},
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  frameWritePending: () => false,
  componentWritePending: () => false,
  saveFrameVersion: (version: FrameVersion) => filed.push(version),
  listFrameVersions: async (frameId: string) =>
    filed
      .filter((v) => v.frameId === frameId)
      .reverse()
      .map(({ html, ...info }) => ({ ...info, htmlBytes: html.length })),
  getFrameVersion: async (frameId: string, versionId: string) =>
    filed.find((v) => v.frameId === frameId && v.id === versionId),
}))

const actions = await import('../server/actions.ts')
const { trackActivity, recordStatus } = await import('../server/orbit/activity.ts')
const { reviewAllowsRestore } = await import('../server/orbit/frameChanges.ts')
const { transaction } = await import('../server/journal.ts')
const { chatTurns } = await import('../src/lib/agentChat.ts')
const { store } = await import('../server/store.ts')
const { execTool, newRunState } = await import('../server/resident.ts')
const { DEFAULT_ROLE_ID, roleName } = await import('../shared/agents.ts')

const agent = () => actions.resolveActor({ name: roleName(DEFAULT_ROLE_ID), kind: 'agent' })
const person = () => actions.resolveActor({ name: 'Vera', kind: 'user' })
const call = (name: string, input: unknown) => ({ type: 'tool_use' as const, id: 't1', name, input })

const BEFORE = '<!doctype html><html><body><h1>Alpha</h1><p>the design the person made</p></body></html>'
const AFTER =
  '<!doctype html><html><body><main><h2>Beta</h2><section>the agent’s redesign, nothing alike</section></main></body></html>'

let canvasId: string
let frameId: string

interface Listed {
  frame: { id: string; name: string }
  versions: { id: string; savedBy: string; savedByKind?: string; width: number; height: number; htmlBytes: number }[]
}

async function listVersions(): Promise<Listed> {
  const result = await execTool(call('list_frame_versions', { frame_id: frameId }), canvasId, agent(), newRunState())
  expect(result.is_error).toBeUndefined()
  return JSON.parse(String(result.content)) as Listed
}

beforeEach(async () => {
  filed.length = 0
  actions.wire(
    () => {},
    () => {},
  )
  canvasId = store.createCanvas('versions', 'vera').id
  frameId = actions.createFrame(canvasId, { name: 'Home', width: 390, height: 844, html: BEFORE }, person())!.id
  /* the agent's redesign, at another size: what it replaced is filed */
  const redesign = await execTool(
    call('set_frame_html', { frame_id: frameId, html: AFTER }),
    canvasId,
    agent(),
    newRunState(),
  )
  expect(redesign.is_error).toBeUndefined()
  await execTool(call('update_frame', { frame_id: frameId, width: 1280 }), canvasId, agent(), newRunState())
})

describe('the Orbit goes back to an earlier version of a frame', () => {
  it('lists the design its redesign replaced, by whom, without the HTML', async () => {
    const listed = await listVersions()
    expect(listed.frame).toMatchObject({ id: frameId, name: 'Home' })
    expect(listed.versions).toHaveLength(1)
    expect(listed.versions[0]).toMatchObject({ savedBy: 'Vera', savedByKind: 'user', width: 390, height: 844 })
    expect(listed.versions[0]!.htmlBytes).toBe(BEFORE.length)
    expect(listed.versions[0]).not.toHaveProperty('html')
  })

  it('restores the HTML and size, and files the redesign so the restore can be undone', async () => {
    const [original] = (await listVersions()).versions
    const runState = newRunState()
    const result = await execTool(
      call('restore_frame_version', { frame_id: frameId, version_id: original!.id }),
      canvasId,
      agent(),
      runState,
    )
    expect(result.is_error).toBeUndefined()
    expect(String(result.content)).toContain('can be undone')

    const frame = store.getFrame(frameId)!
    expect(frame.html).toContain('<h1>Alpha</h1>')
    expect(frame.html).not.toContain('Beta')
    expect([frame.width, frame.height]).toEqual([390, 844])
    /* a design change like any other: the run delivered it, and still has to look at it */
    expect(runState.mutatedFrames.has(frameId)).toBe(true)
    expect(runState.verifiedFrames.has(frameId)).toBe(false)

    /* the redesign is on file now, ahead of the original, and attributed to the agent */
    const after = (await listVersions()).versions
    expect(after).toHaveLength(2)
    expect(after[0]).toMatchObject({ savedBy: roleName(DEFAULT_ROLE_ID), savedByKind: 'agent', width: 1280 })
    expect(after[1]!.id).toBe(original!.id)
  })

  it('refuses a version that is not this frame’s, and says where the ids come from', async () => {
    const result = await execTool(
      call('restore_frame_version', { frame_id: frameId, version_id: 'nope' }),
      canvasId,
      agent(),
      newRunState(),
    )
    expect(result.is_error).toBe(true)
    expect(String(result.content)).toContain('list_frame_versions')
    expect(store.getFrame(frameId)!.html).toContain('Beta')
  })

  it('reaches only frames on its own canvas', async () => {
    const other = store.createCanvas('elsewhere', 'vera').id
    const elsewhere = actions.createFrame(other, { name: 'Away', html: BEFORE }, person())!.id
    for (const [name, input] of [
      ['list_frame_versions', { frame_id: elsewhere }],
      ['restore_frame_version', { frame_id: elsewhere, version_id: 'any' }],
    ] as const) {
      const result = await execTool(call(name, input), canvasId, agent(), newRunState())
      expect(result.is_error).toBe(true)
      expect(String(result.content)).toBe('frame not found on this canvas')
    }
  })

  it('refuses a call without a version id before it runs', async () => {
    const result = await execTool(
      call('restore_frame_version', { frame_id: frameId }),
      canvasId,
      agent(),
      newRunState(),
    )
    expect(result.is_error).toBe(true)
    expect(String(result.content)).toContain('version_id')
  })
})

describe('Orbit frame review', () => {
  function card(): AgentTask {
    return { id: 'work', status: 'Revise', queuedBy: 'Vera', agentName: agent().name, color: 'blue', startedAt: 1 }
  }

  it('pins the first version of each attempt, despite the prior same-name burst, guidance and activity rotation', async () => {
    const work = card()
    for (const [from, to] of [
      ['Beta', 'Gamma'],
      ['Gamma', 'Delta'],
    ] as const) {
      const actor = agent()
      const activity = trackActivity(actor, work, () => {})
      const state = newRunState()
      const result = await execTool(
        call('edit_frame_html', { frame_id: frameId, old_str: from, new_str: to }),
        canvasId,
        actor,
        state,
      )
      expect(result.is_error).toBeUndefined()
      activity.archive()
      for (let i = 0; i < 30; i++) recordStatus(actor, String(i))
      actions.updateFrame(frameId, { width: store.getFrame(frameId)!.width + 1 }, actor)
      activity.close()
    }
    work.endedAt = Date.now()
    const [turn] = chatTurns([structuredClone(work)], [], 'vera')
    expect(turn!.activity).toHaveLength(20)
    const [first, second] = turn!.reviews!
    expect(first!.previous).toBe(true)
    expect(second!.previous).toBeUndefined()
    expect(first!.id).not.toBe(second!.id)
    const frame = store.getFrame(frameId)!
    const [change] = second!.frames
    expect(second!.frames).toEqual([
      { frameId, kind: 'changed', beforeId: filed.at(-1)!.id, updatedAt: frame.updatedAt },
    ])
    expect(filed.find((v) => v.id === first!.frames[0]!.beforeId)?.html).toContain('Beta')
    expect(filed.find((v) => v.id === change!.beforeId)?.html).toContain('Gamma')
    expect(reviewAllowsRestore(work, first!.id, frame, first!.frames[0]!.beforeId!)).toBe(false)
    expect(reviewAllowsRestore(work, second!.id, frame, change!.beforeId!)).toBe(true)
    expect(reviewAllowsRestore(work, second!.id, frame, 'unrelated')).toBe(false)
    expect(reviewAllowsRestore(work, second!.id, { ...frame, locked: true }, change!.beforeId!)).toBe(false)
    actions.updateFrame(frameId, { name: 'Renamed by Vera' }, person())
    expect(reviewAllowsRestore(work, second!.id, frame, change!.beforeId!)).toBe(false)
  })

  it('ignores reads, no-ops, failures, rolled-back writes and another actor with the same name', async () => {
    const work = card()
    const actor = agent()
    const activity = trackActivity(actor, work, () => {})
    const state = newRunState()
    await execTool(call('get_frame_html', { frame_id: frameId }), canvasId, actor, state)
    await execTool(
      call('edit_frame_html', { frame_id: frameId, old_str: 'absent', new_str: 'new' }),
      canvasId,
      actor,
      state,
    )
    actions.updateFrame(frameId, { width: 1280 }, actor)
    actions.updateFrame(frameId, { html: BEFORE }, agent())
    expect(() =>
      transaction(() => {
        actions.updateFrame(frameId, { html: AFTER }, actor)
        throw Error('refused')
      }),
    ).toThrow('refused')
    activity.close()
    actions.updateFrame(frameId, { html: AFTER }, actor)
    expect(work.orbitActivity?.some((e) => e.review)).toBeFalsy()
  })

  it('bounds saved attempts and frames without replacing the first version or losing newer stamps', () => {
    const work = card()
    for (let i = 0; i < 4; i++) {
      const actor = agent()
      const activity = trackActivity(actor, work, () => {})
      actions.updateFrame(frameId, { width: 650 + i }, actor)
      if (i === 3) {
        for (let j = 0; j < 32; j++) actions.createFrame(canvasId, { name: String(j) }, actor)
        actions.updateFrame(frameId, { width: 750 }, actor)
      }
      activity.close()
    }
    const reviews = work.orbitActivity!.map((e) => e.review!)
    expect(reviews).toHaveLength(3)
    expect(reviews[2]!.truncated).toBe(true)
    expect(reviews[2]!.frames).toHaveLength(32)
    expect(reviews[2]!.frames[0]).toMatchObject({
      frameId,
      beforeId: filed.at(-1)!.id,
      updatedAt: store.getFrame(frameId)!.updatedAt,
    })
    expect(filed.at(-1)!.width).toBe(652)
  })

  it('does not offer an intermediate edit as the original design of a blank frame', () => {
    const work = card()
    const frame = actions.createFrame(canvasId, { name: 'Blank' }, person())!
    const actor = agent()
    const activity = trackActivity(actor, work, () => {})
    actions.updateFrame(frame.id, { html: BEFORE }, actor)
    actions.updateFrame(frame.id, { html: AFTER }, actor, { replace: true })
    activity.close()
    expect(work.orbitActivity![0]!.review!.frames[0]).toMatchObject({ frameId: frame.id, beforeId: null })
  })

  it('never restores across an intervening edit, even after Orbit writes again', () => {
    const work = card()
    const actor = agent()
    const activity = trackActivity(actor, work, () => {})
    const frame = actions.updateFrame(frameId, { width: 600 }, actor)!
    actions.updateFrame(frameId, { height: 900 }, person())
    actions.updateFrame(frameId, { html: BEFORE }, actor)
    activity.close()
    work.failedAt = Date.now()
    const review = work.orbitActivity![0]!.review!
    expect(review.frames).toEqual([
      { frameId, kind: 'changed', updatedAt: frame.updatedAt, interrupted: true, beforeId: filed[1]!.id },
    ])
    expect(filed[1]!.width).toBe(1280)
    expect(reviewAllowsRestore(work, review.id, frame, filed[1]!.id)).toBe(false)
  })

  it('keeps new frames separate from changed frames on a scripted follow-up and restores only the latter', async () => {
    const { bindCanvasTools } = await import('../server/resident/execTool.ts')
    const { toolRegistry } = await import('../server/resident/toolRegistry.ts')
    const { runCode } = await import('../packages/orbit/src/code.ts')
    const { RESIDENT_TOOLS } = await import('../server/resident.ts')
    const { runCanvasWrite } = await import('../server/canvasWrites.ts')
    const root = { ...card(), endedAt: 2 }
    const work: TaskFeedback = {
      id: 'f',
      taskId: root.id,
      canvasId,
      agentName: agent().name,
      from: 'Vera',
      text: 'More',
      at: 3,
    }
    const actor = agent()
    const activity = trackActivity(actor, work, () => {})
    const runState = newRunState()
    const tools = RESIDENT_TOOLS.filter((t) => ['create_frame', 'edit_frame_html'].includes(t.name))
    const execute = bindCanvasTools({
      tools,
      canvasId,
      actor,
      runState,
      allowed: async () => true,
      canceled: () => false,
    })
    const mode = toolRegistry({ runTools: tools, execute, runState, canvasId }, undefined, true).codeMode!
    const code = `
      const {id} = await tools.create_frame({name:'New', width:400, height:300, html:${JSON.stringify(BEFORE)}})
      await tools.edit_frame_html({frame_id:id, old_str:'Alpha', new_str:'New design'})
      await tools.edit_frame_html({frame_id:'${frameId}', old_str:'Beta', new_str:'Gamma'})
      return id
    `
    const { output } = await runCode(mode, { code }, {}, new AbortController().signal)
    expect(output.is_error, String(output.content)).toBeFalsy()
    const result = JSON.parse(String(output.content))
    activity.close()
    work.completedAt = Date.now()
    const [parent, reply] = chatTurns([root], [work], 'vera')
    expect(parent!.reviews).toBeUndefined()
    const review = reply!.reviews![0]!
    const frame = store.getFrame(frameId)!
    const created = store.getFrame(result)!
    expect(review.frames).toEqual([
      { frameId: created.id, kind: 'created', updatedAt: created.updatedAt },
      { frameId, kind: 'changed', beforeId: filed.at(-1)!.id, updatedAt: frame.updatedAt },
    ])
    const change = review.frames[1]!
    expect(reviewAllowsRestore(work, review.id, frame, change.beforeId!)).toBe(true)
    const restored = await runCanvasWrite(canvasId, {
      type: 'restore-version',
      frameId,
      actor: person(),
      versionId: change.beforeId!,
      ifUpdatedAt: change.updatedAt,
    })
    expect(restored?.frame.html).toContain('Beta')
    expect(created.html).toContain('New design')
    expect(reviewAllowsRestore(work, review.id, frame, change.beforeId!)).toBe(false)
  })
})
