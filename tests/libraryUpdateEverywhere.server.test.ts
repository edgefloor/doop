import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LibraryUpdatePreview, LibraryUpdateReport as Report } from '../src/lib/api'
import { Client, startServer, type Server } from './harness'

/* "Update everywhere" on the real server and database: one request from the
   library's side pulls its latest publication into every canvas of the
   workspace using it. The server is restarted first and canvases go idle
   before the real run (CANVAS_IDLE_MS is short), so no consumer has its frame
   HTML in memory when it is reached: each has to be loaded to be rewritten. */

const env = { CANVAS_IDLE_MS: '1500' }
const doc = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`

interface FrameBody {
  id: string
  html: string
  updatedAt: number
  approval?: { status: string }
}
interface CanvasBody {
  frames: FrameBody[]
}
interface LibraryBody {
  updates: { id: string; name: string }[]
  behind?: { id: string; name: string; components: string[] }[]
}

function targetFor(review: LibraryUpdatePreview, id: string) {
  const consumer = review.consumers.find((entry) => entry.canvas_id === id)
  if (!consumer) throw new Error(`Missing consumer ${id} in the review`)
  return { canvas_id: id, revision: consumer.revision }
}

describe('update everywhere', () => {
  let server: Server
  let owner: Client
  let workspaceId: string
  let libraryId: string
  let consumers: { id: string; name: string }[]

  const json = async <T>(res: Response) => (await res.json()) as T
  const canvasOf = async (id: string) => json<CanvasBody>(await owner.get(`/api/canvases/${id}`))
  const libraryOf = async (id: string) => json<LibraryBody>(await owner.get(`/api/canvases/${id}/library`))
  const create = async (name: string) =>
    (await json<{ id: string }>(await owner.post('/api/canvases', { name, workspaceId }))).id
  const updatePath = (id = libraryId) => `/api/canvases/${id}/library/update-consumers`
  const review = async (client: Client) => {
    const res = await client.get(updatePath())
    expect(res.status, await res.clone().text()).toBe(200)
    return json<LibraryUpdatePreview>(res)
  }
  const update = (client: Client, body: object = {}) => client.post(updatePath(), body)
  const apply = async (client: Client, reviewed: { canvas_id: string; revision: string }[]) => {
    const res = await update(client, { reviewed })
    expect(res.status, await res.clone().text()).toBe(200)
    return json<Report>(res)
  }
  const publishLabel = async (find: string, replace: string) => {
    const edit = await owner.patch(`/api/canvases/${libraryId}/components/Button`, { find, replace })
    expect(edit.status, await edit.clone().text()).toBe(200)
    expect((await owner.post(`/api/canvases/${libraryId}/library/publish`, {})).status).toBe(200)
  }
  /** canvases with frame HTML in memory, as /healthz/store reports it */
  const loadedCanvases = async () =>
    ((await (await fetch(`${server.base}/healthz/store`)).json()) as { loaded: number }).loaded

  beforeAll(async () => {
    server = await startServer(env)
    const first = server
    owner = await new Client(first).signUp('owner@everywhere.test', 'Owner')
    workspaceId = (await json<{ id: string }>(await owner.post('/api/workspaces', { name: 'Team' }))).id
    libraryId = await create('Design system')
    const made = await owner.post(`/api/canvases/${libraryId}/components`, {
      name: 'Button',
      html: '<button class="btn"><span data-tondo-part="title" data-tondo-prop="label">Start</span></button>',
      css: '.btn { padding: 8px 14px }',
    })
    expect(made.status, await made.clone().text()).toBe(200)
    expect((await owner.post(`/api/canvases/${libraryId}/library/publish`, {})).status).toBe(200)

    const button = '<tondo-use component="Button"></tondo-use>'
    const overrides = JSON.stringify({ title: { style: { color: 'red' } } })
    const custom = `<tondo-use component="Button" label="Buy now" overrides='${overrides}'></tondo-use>`
    consumers = []
    for (const name of ['Landing', 'Pricing', 'Docs']) {
      const id = await create(name)
      const frame = await owner.post(`/api/canvases/${id}/frames`, {
        name: 'Hero',
        html: doc(name === 'Landing' ? button + custom : button),
      })
      expect(frame.status).toBe(200)
      consumers.push({ id, name })
    }
    /* Landing's frame keeps its sign-off when its instances follow the library */
    const hero = (await canvasOf(consumers[0]!.id)).frames[0]!
    const approved = await owner.put(`/api/frames/${hero.id}/approval`, {
      status: 'ready_for_dev',
      expectedUpdatedAt: hero.updatedAt,
    })
    expect(approved.status, await approved.clone().text()).toBe(200)

    await publishLabel('Start', 'Begin')

    await first.stop({ keepData: true })
    server = await startServer(env, first.dataDir)
    owner = new Client(server)
    const signIn = await owner.post('/api/auth/sign-in/email', {
      email: 'owner@everywhere.test',
      password: 'password12345',
    })
    expect(signIn.status).toBe(200)
  }, 120_000)

  afterAll(() => server?.stop())

  it('tells the library which canvases are on an older version', async () => {
    const status = await libraryOf(libraryId)
    expect(status.behind?.map((entry) => entry.name).sort()).toEqual(['Docs', 'Landing', 'Pricing'])
    expect(status.behind?.[0]?.components).toEqual(['Button'])
    const listed = await json<{ id: string; usedBy: number; behind: number }[]>(
      await owner.get(`/api/workspaces/${workspaceId}/libraries`),
    )
    expect(listed).toMatchObject([{ id: libraryId, usedBy: 3, behind: 3 }])
    /* a canvas that only uses the library has nobody behind it */
    expect((await libraryOf(consumers[0]!.id)).behind).toEqual([])
  })

  it('reviews the waiting uses without changing their frames, approval or linked revisions', async () => {
    const landing = consumers[0]!.id
    const before = (await canvasOf(landing)).frames[0]!
    expect(before.approval?.status).toBe('ready_for_dev')
    expect(before.html).toContain('>Start</span>')
    const preview = await review(owner)
    expect(preview.library).toEqual({ canvas_id: libraryId, canvas_name: 'Design system' })
    expect(preview.consumers).toHaveLength(consumers.length)
    for (const { id, name } of consumers) {
      expect(preview.consumers).toContainEqual({
        canvas_id: id,
        canvas_name: name,
        components: [{ name: 'Button', from: 1, to: 2 }],
        editable: true,
        revision: expect.stringMatching(/\S/),
      })
    }
    expect((await canvasOf(landing)).frames[0]).toEqual(before)
    expect((await libraryOf(libraryId)).behind).toHaveLength(3)
  })

  it('rejects malformed reviews before applying even a valid entry or falling back to updating everyone', async () => {
    const target = targetFor(await review(owner), consumers[0]!.id)
    for (const body of [
      { review: [target] },
      { reviewed: null },
      { reviewed: [] },
      { reviewed: [target, target] },
      { reviewed: [target, { canvas_id: consumers[1]!.id, revision: 'invalid' }] },
      { reviewed: [target, { canvas_id: consumers[1]!.id }] },
      { reviewed: [{ ...target, revision: '' }] },
    ]) {
      expect((await update(owner, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await libraryOf(libraryId)).behind).toHaveLength(3)
    expect((await canvasOf(target.canvas_id)).frames[0]!.html).toContain('>Start</span>')
  })

  it('skips, and reports, the canvases the caller may not edit', async () => {
    /* someone outside the workspace who may edit the library canvas by its link,
       and only look at one of the canvases using it */
    expect((await owner.patch(`/api/canvases/${libraryId}`, { linkAccess: 'edit' })).status).toBe(200)
    expect((await owner.patch(`/api/canvases/${consumers[0]!.id}`, { linkAccess: 'view' })).status).toBe(200)
    const guest = await new Client(server).signUp('guest@everywhere.test', 'Guest')

    const preview = await review(guest)
    expect(preview.consumers).toEqual([
      {
        canvas_id: consumers[0]!.id,
        canvas_name: 'Landing',
        components: [{ name: 'Button', from: 1, to: 2 }],
        editable: false,
        revision: expect.any(String),
      },
    ])
    const restricted = await apply(guest, [targetFor(preview, consumers[0]!.id)])
    expect(restricted.canvases).toEqual([])
    expect(restricted.skipped).toMatchObject([{ canvas_id: consumers[0]!.id, reason: 'no_edit_access' }])

    const res = await update(guest)
    expect(res.status, await res.clone().text()).toBe(200)
    const report = await json<Report>(res)
    expect(report.canvases).toEqual([])
    expect(report.skipped).toHaveLength(3)
    expect(report.skipped.every((entry) => entry.reason === 'no_edit_access')).toBe(true)
    /* named only where the guest can open the canvas */
    expect(report.skipped.flatMap((entry) => entry.canvas_name ?? [])).toEqual(['Landing'])
    expect(report.skipped.flatMap((entry) => entry.canvas_id ?? [])).toEqual([consumers[0]!.id])
    /* and the library's own count of who is behind shows a guest only that one */
    const seen = await json<LibraryBody>(await guest.get(`/api/canvases/${libraryId}/library`))
    expect(seen.behind?.map((entry) => entry.name)).toEqual(['Landing'])

    expect((await libraryOf(libraryId)).behind).toHaveLength(3)
    expect((await owner.patch(`/api/canvases/${libraryId}`, { linkAccess: 'view' })).status).toBe(200)
    expect((await guest.get(updatePath())).status).toBe(403)
    expect((await owner.patch(`/api/canvases/${libraryId}`, { linkAccess: 'none' })).status).toBe(200)
    expect((await guest.get(updatePath())).status).toBe(403)
    expect((await update(guest)).status).toBe(403)
  })

  it('counts only visible uses and enforces the workspace publishing policy on review and apply', async () => {
    const workspace = `/api/workspaces/${workspaceId}`
    const email = 'member@everywhere.test'
    const member = await new Client(server).signUp(email, 'Member')
    expect((await owner.post(`${workspace}/members`, { email })).status).toBe(200)
    const docs = targetFor(await review(member), consumers[2]!.id)
    const folder = await json<{ id: string }>(await owner.post(`${workspace}/folders`, { name: 'Private' }))
    expect((await owner.patch(`${workspace}/folders/${folder.id}`, { access: 'none' })).status).toBe(200)
    expect((await owner.put(`/api/canvases/${consumers[2]!.id}/folder`, { folderId: folder.id })).status).toBe(200)

    /* The member reviewed Docs before it became private. Applying that selection cannot disclose its identity. */
    const revoked = await apply(member, [docs])
    expect(revoked.canvases).toEqual([])
    expect(revoked.skipped).toEqual([{ reason: 'no_edit_access', message: expect.any(String) }])
    const preview = await review(member)
    expect(preview.consumers.map((entry) => entry.canvas_name).sort()).toEqual(['Landing', 'Pricing'])
    expect(await (await member.get(`${workspace}/libraries`)).json()).toMatchObject([
      { id: libraryId, usedBy: 2, behind: 2 },
    ])
    expect((await owner.patch(workspace, { libraryPublish: 'admins' })).status).toBe(200)
    expect((await member.get(updatePath())).status).toBe(403)
    const reviewed = [targetFor(preview, consumers[0]!.id)]
    expect((await update(member, { reviewed })).status).toBe(403)
    expect((await owner.patch(workspace, { libraryPublish: 'everyone' })).status).toBe(200)
  })

  it('updates every canvas, loading the ones whose frame HTML is not in memory', async () => {
    await expect.poll(loadedCanvases, { timeout: 10_000, interval: 250 }).toBe(0)

    const res = await update(owner)
    expect(res.status, await res.clone().text()).toBe(200)
    const report = await json<Report>(res)
    expect(report.skipped).toEqual([])
    expect(report.canvases.map((entry) => entry.canvas_name).sort()).toEqual(['Docs', 'Landing', 'Pricing'])
    for (const entry of report.canvases) {
      expect(entry.updated).toEqual(['Button'])
      expect(entry.frames_changed).toBe(1)
      expect(entry.approvals_withdrawn).toBe(0)
    }

    for (const consumer of consumers) {
      const frame = (await canvasOf(consumer.id)).frames[0]!
      expect(frame.html).toContain('Begin')
      expect(frame.html).not.toContain('Start')
      expect((await libraryOf(consumer.id)).updates).toEqual([])
    }
    /* a frame following its components keeps its sign-off */
    expect((await canvasOf(consumers[0]!.id)).frames[0]!.approval?.status).toBe('ready_for_dev')
    expect((await libraryOf(libraryId)).behind).toEqual([])
  }, 30_000)

  it('has nothing left to do afterwards, and is refused on a canvas that is not a library', async () => {
    const again = await json<Report>(await update(owner))
    expect(again.canvases).toEqual([])
    expect(again.skipped).toEqual([])

    expect((await review(owner)).consumers).toEqual([])
    expect((await owner.get(updatePath(consumers[0]!.id))).status).toBe(400)
    const res = await owner.post(updatePath(consumers[0]!.id), {})
    expect(res.status).toBe(400)
    expect((await json<{ error: string }>(res)).error).toContain('has not published a library')

    const personal = (await json<{ id: string }>(await owner.post('/api/canvases', { name: 'Mine' }))).id
    expect((await owner.get(updatePath(personal))).status).toBe(402)
    const walled = await owner.post(updatePath(personal), {})
    expect(walled.status).toBe(402)
  })

  it('skips a newer publication until reviewed again, then updates only the selected canvas', async () => {
    const landing = consumers[0]!.id
    await publishLabel('Begin', 'Continue')
    const original = targetFor(await review(owner), landing)
    const before = (await canvasOf(landing)).frames[0]!
    expect(before.html).toContain('>Begin</span>')
    const customizedLabel = /<span\b[^>]*style="color: red"[^>]*>Buy now<\/span>/
    expect(before.html).toMatch(customizedLabel)

    await publishLabel('Continue', 'Launch')
    const stale = await apply(owner, [original])
    expect(stale.canvases).toEqual([])
    expect(stale.skipped).toMatchObject([{ canvas_id: landing, canvas_name: 'Landing', reason: 'changed' }])
    expect((await canvasOf(landing)).frames[0]).toEqual(before)
    const fresh = await review(owner)
    expect(fresh.consumers).toHaveLength(3)
    expect(fresh.consumers[0]!.components).toEqual([{ name: 'Button', from: 2, to: 4 }])
    const retry = targetFor(fresh, landing)
    expect(retry.revision).not.toBe(original.revision)

    await server.settleWrites()
    await server.dropIdle(landing)
    const applied = await apply(owner, [retry])
    expect(applied.skipped).toEqual([])
    expect(applied.canvases).toMatchObject([
      { canvas_id: landing, updated: ['Button'], frames_changed: 1, approvals_withdrawn: 0 },
    ])
    const frame = (await canvasOf(landing)).frames[0]!
    expect(frame.html).toContain('>Launch</span>')
    expect(frame.html).not.toContain('>Begin</span>')
    expect(frame.html).toMatch(customizedLabel)
    expect(frame.approval?.status).toBe('ready_for_dev')

    const remaining = await review(owner)
    expect(remaining.consumers.map((entry) => entry.canvas_name).sort()).toEqual(['Docs', 'Pricing'])
    for (const { id } of consumers.slice(1)) {
      expect((await canvasOf(id)).frames[0]!.html).toContain('>Begin</span>')
    }
  })
})
