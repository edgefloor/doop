import { afterAll, beforeAll, expect, it } from 'vitest'
import { learnApi as api, type LearnDraft, type LearnAttempt } from '../shared/learn.ts'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
let publisher: Client
let student: Client
let owner: Client
let outsider: Client
let workspaceId: string
let studentId: string

beforeAll(async () => {
  server = await startServer({ ADMIN_EMAILS: 'publisher@test.dev' })
  publisher = await new Client(server).signUp('publisher@test.dev', 'Publisher')
  student = await new Client(server).signUp('student@test.dev', 'Student')
  owner = await new Client(server).signUp('owner@test.dev', 'Owner')
  outsider = await new Client(server).signUp('other@test.dev', 'Other')
  workspaceId = (await (await owner.post('/api/workspaces', { name: 'Studio' })).json()).id
  const add = await owner.post(`/api/workspaces/${workspaceId}/members`, { email: 'student@test.dev' })
  studentId = (await add.json()).member.userId
  await outsider.post('/api/workspaces', { name: 'Elsewhere' })
}, 70_000)
afterAll(() => server?.stop())

function fixture(slug: string): LearnDraft {
  return {
    slug,
    scope: 'organization',
    title: 'Fixture',
    summary: '',
    course: 'Course',
    module: 'Module',
    courseOrder: 1,
    moduleOrder: 1,
    lessonOrder: 1,
    whopUrl: 'https://whop.com/test',
    model: 'Model',
    effort: 'High',
    settings: '',
    date: '2026-12-01',
    assets: [],
    references: [],
    prompts: ['Test prompt'],
    expectedElements: ['Test element'],
    criteria: ['One', 'Two'],
    template: null,
    brand: null,
  }
}
const start = { requestId: 'same', restart: false, version: 1 }
const save = (client: Client, draft: LearnDraft, publish = true) => client.post(api.instructor, { draft, publish })

async function success(response: Response) {
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body
}

it('limits publication to authenticated instructors in their own organization, and never leaks drafts', async () => {
  const draft = fixture('organization-only')
  expect((await new Client(server).get(api.catalog)).status).toBe(401)
  expect((await student.get(api.instructor)).status).toBe(403)
  expect((await student.post(api.instructor, { draft, publish: true, role: 'admin', userId: studentId })).status).toBe(
    403,
  )
  expect((await save(owner, { ...draft, scope: 'platform' })).status).toBe(403)
  expect((await save(owner, draft, false)).status).toBe(200)
  expect(await success(await student.get(api.status))).toEqual({ visible: false })
  expect((await student.post(api.start(draft.slug), start)).status).toBe(404)
  expect((await save(outsider, draft)).status).toBe(409)
  expect((await outsider.get(api.catalog + '?workspaceId=' + workspaceId)).status).toBe(403)
  expect(await success(await outsider.get(api.instructor))).toMatchObject({
    scopes: ['organization'],
    entries: [],
    workspaces: [{ name: 'Elsewhere' }],
    providers: { templates: true, brands: true },
  })
  expect(await success(await save(owner, draft))).toMatchObject({ publishedVersion: 1 })
  expect(await success(await student.get(api.status))).toEqual({ visible: true })
  expect(await success(await outsider.get(api.catalog))).toMatchObject({ lessons: [] })
  expect((await outsider.post(api.start(draft.slug), start)).status).toBe(404)
  expect((await save(owner, { ...draft, title: 'Draft only' }, false)).status).toBe(200)
  expect(await success(await student.get(api.catalog))).toMatchObject({
    lessons: [{ ...draft, version: 1 }],
    scopes: [],
  })
  expect(await success(await owner.get(api.instructor))).toMatchObject({
    entries: [{ draft: { title: 'Draft only' } }],
  })
})

it('validates server-owned inputs, publication metadata and exact resource pins', async () => {
  const draft = fixture('validation')
  for (const invalid of [
    { slug: 'instructor' },
    { slug: 'bad/path' },
    { criteria: [] },
    { date: '2026-02-31' },
    { assets: ['javascript:bad'] },
    { whopUrl: 'https://whop.com.example.org' },
    { workspaceId: 'other' },
    { version: 2 },
  ]) {
    expect((await save(owner, { ...draft, ...invalid })).status).toBe(400)
  }
  expect((await save(owner, { ...draft, template: { id: 'missing', version: 1 } })).status).toBe(409)
  expect((await save(owner, { ...draft, brand: { kit: { id: 'missing', version: 1 }, mode: 'copy' } })).status).toBe(
    409,
  )
  expect((await save(owner, { ...draft, prompts: [], date: '' }, false)).status).toBe(200)
})

it('keeps old work pinned, retries and resumes privately, and counts distinct learners without exposing designs', async () => {
  const draft = fixture('private-exercise')
  const path = api.start(draft.slug)
  await success(await save(owner, draft))
  expect((await student.post(path, { ...start, userId: studentId, workspaceId })).status).toBe(400)
  const [first, retry] = await Promise.all([student.post(path, start), student.post(path, start)])
  const attempt: LearnAttempt = await success(first)
  expect(await success(retry)).toEqual(attempt)
  expect(await success(await student.post(path, { ...start, requestId: 'resume' }))).toEqual(attempt)
  expect(attempt).toMatchObject({ slug: draft.slug, version: 1, checked: [], completed: false })
  const url = api.canvas(attempt.canvasId)
  expect((await owner.get('/api/canvases/' + attempt.canvasId)).ok).toBe(false)
  expect(await success(await owner.get(url))).toBeNull()
  expect((await owner.patch(url, { checked: [0], completed: false })).status).toBe(404)
  expect((await student.patch(url, { checked: [2], completed: false })).status).toBe(400)
  expect((await student.patch(url, { checked: [0, 0], completed: true })).status).toBe(400)
  expect((await student.patch(url, { checked: [0], completed: true })).status).toBe(400)
  const change = { checked: [0, 1], completed: true }
  await success(await student.patch(url, change))
  await success(await save(owner, { ...draft, title: 'Next', criteria: ['New'] }))
  expect(await success(await student.get(url))).toEqual({
    lesson: { ...draft, version: 1 },
    attempt: { ...attempt, ...change },
  })
  expect((await student.post(path, { ...start, restart: true, requestId: 'stale' })).status).toBe(409)
  const restart = { ...start, version: 2, restart: true, requestId: 'new' }
  const next = await success(await student.post(path, restart))
  expect(next.canvasId).not.toBe(attempt.canvasId)
  expect(next).toMatchObject({ version: 2, checked: [], completed: false })
  expect(await success(await student.post(path, restart))).toEqual(next)
  expect(await success(await student.post(path, start))).toEqual({ ...attempt, ...change })
  expect(await success(await student.get(api.catalog))).toMatchObject({ attempts: [next] })
  const dashboard = await success(await owner.get(api.instructor))
  expect(dashboard.entries).toContainEqual({
    workspaceId,
    draft: { ...draft, title: 'Next', criteria: ['New'] },
    publishedVersion: 2,
    started: 1,
    completed: 1,
  })
  expect(JSON.stringify(dashboard)).not.toContain(attempt.canvasId)
  expect(JSON.stringify(dashboard)).not.toContain(studentId)
})

it('allows instance admins to publish ordered platform lessons and isolates exercise copies per member', async () => {
  const draft: LearnDraft = { ...fixture('platform-example'), scope: 'platform' }
  await success(await save(publisher, draft))
  await success(await save(publisher, { ...draft, slug: 'first', courseOrder: 0, course: 'First' }))
  expect(await success(await outsider.get(api.catalog))).toMatchObject({
    lessons: [{ slug: 'first' }, { slug: draft.slug }],
  })
  expect((await save(owner, draft)).status).toBe(403)
  const a = await success(await student.post(api.start(draft.slug), start))
  const b = await success(await outsider.post(api.start(draft.slug), start))
  expect(a.canvasId).not.toBe(b.canvasId)
  expect(await success(await publisher.get(api.canvas(a.canvasId)))).toBeNull()
  expect((await publisher.get('/api/canvases/' + a.canvasId)).ok).toBe(false)
})

it('ties delegated teaching to live membership and refuses forced shared destinations', async () => {
  const draft = fixture('delegated')
  await server.sql(`INSERT INTO learn_instructors (workspace_id, user_id) VALUES ('${workspaceId}', '${studentId}')`)
  await success(await save(student, draft))
  expect((await save(student, { ...draft, scope: 'platform' })).status).toBe(403)
  await success(await owner.patch('/api/workspaces/' + workspaceId, { personalCanvases: 'off' }))
  expect((await student.post(api.start(draft.slug), start)).status).toBe(403)
  await success(await owner.delete(`/api/workspaces/${workspaceId}/members/${studentId}`))
  expect((await student.get(api.instructor)).status).toBe(403)
  expect((await student.post(api.start(draft.slug), start)).status).toBe(404)
  expect(await server.sql('SELECT * FROM learn_instructors')).toEqual([])
})

it('offers only teaching workspaces and requires a validated destination when several are available', async () => {
  const author = await new Client(server).signUp('multi@test.dev', 'Multi')
  const first = await success(await author.post('/api/workspaces', { name: 'First studio' }))
  const second = await success(await author.post('/api/workspaces', { name: 'Second studio' }))
  await owner.post('/api/workspaces/' + workspaceId + '/members', { email: 'multi@test.dev' })
  const { workspaces } = await success(await author.get(api.instructor))
  expect(workspaces).toHaveLength(2)
  expect(workspaces).toContainEqual({ id: second.id, name: 'Second studio' })
  expect(workspaces).toContainEqual({ id: first.id, name: 'First studio' })
  const draft = fixture('multi-workspace')
  expect((await save(author, draft)).status).toBe(400)
  const publish = (id: string) => author.post(api.instructor + '?workspaceId=' + id, { draft, publish: true })
  expect((await publish(workspaceId)).status).toBe(403)
  expect(await success(await publish(second.id))).toMatchObject({ workspaceId: second.id })
  expect((await publish(first.id)).status).toBe(409)
  expect(await success(await author.get(api.catalog + '?workspaceId=' + first.id))).toMatchObject({
    lessons: expect.not.arrayContaining([expect.objectContaining({ slug: draft.slug })]),
  })
})

it('replays the exact template and kit in a private canvas after both publishers release updates', async () => {
  const source = await success(await publisher.post('/api/canvases', { name: 'Course file' }))
  const frames = '/api/canvases/' + source.id + '/frames'
  await success(await publisher.post(frames, { name: 'Initial frame', html: '<main>First exercise</main>' }))
  const template = {
    canvasId: source.id,
    visibility: 'platform',
    name: 'Course starter',
    description: '',
    tags: [],
    category: '',
    cover: null,
  }
  const starter = await success(await publisher.post('/api/tondo/templates', template))
  const brand = {
    visibility: 'platform',
    name: 'Course kit',
    content: {
      colors: [{ name: '--lesson-ink', value: '#123456' }],
      typography: [],
      spacing: [],
      components: [],
      logos: [],
      assets: [],
      variants: [],
      guidelines: 'Keep contrast high.',
    },
  }
  const saved = await success(await publisher.post('/api/tondo/brands/save', brand))
  const kit = { id: saved.id, version: saved.version }
  const lesson: LearnDraft = {
    ...fixture('complete-exercise'),
    scope: 'platform',
    template: { id: starter.id, version: 1 },
    brand: { kit, mode: 'copy' },
  }
  await success(await save(publisher, lesson))
  await success(await publisher.post(frames, { name: 'Later frame' }))
  await success(await publisher.post('/api/tondo/templates', { ...template, id: starter.id }))
  await success(
    await publisher.post('/api/tondo/brands/save', {
      ...brand,
      base: kit,
      content: { ...brand.content, colors: [{ name: '--lesson-ink', value: '#654321' }] },
    }),
  )
  const launch = api.start(lesson.slug)
  const { canvasId } = await success(await student.post(launch, start))
  expect(await success(await student.post(launch, start))).toMatchObject({ canvasId })
  const copy = await success(await student.get('/api/canvases/' + canvasId))
  expect(copy.frames).toMatchObject([{ name: 'Initial frame' }])
  expect(copy.tokens).toContainEqual(expect.objectContaining({ name: '--lesson-ink', value: '#123456' }))
  expect((await publisher.get('/api/canvases/' + canvasId)).ok).toBe(false)
})
