import WebSocket from 'ws'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Webhook } from 'standardwebhooks'
import { beforeAll, afterAll, it, expect } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
const dir = mkdtempSync(join(tmpdir(), 'tondo-whop-'))
const products = join(dir, 'products.json')
const secret = 'ws_' + 'a'.repeat(64)
let server: Server
const endpoint = '/api/tondo/membership'
const whopEnv = {
  TONDO_HOSTED: 'true',
  WHOP_PRODUCTS: 'prod_solo:1,prod_team:2',
  WHOP_ACCOUNT_ID: 'biz_test',
  WHOP_CLIENT_ID: 'app_test',
  WHOP_API_KEY: 'test-api-key',
  WHOP_WEBHOOK_SECRET: secret,
  WHOP_JOIN_URL: 'https://whop.com/test',
  WHOP_MANAGE_URL: 'https://whop.com/manage',
  TONDO_SOURCE_URL: 'https://example.org/source',
  TONDO_SUPPORT_URL: 'https://example.org/help',
  STRIPE_SECRET_KEY: '',
  TEST_WHOP_DATA: products,
  NODE_OPTIONS: '--import=' + new URL('./fixtures/tondo-whop.mjs', import.meta.url).href,
}
beforeAll(async () => {
  writeFileSync(products, JSON.stringify({ Ada: ['prod_solo', 'prod_team'], Bob: ['prod_solo'] }))
  server = await startServer(whopEnv)
})
afterAll(async () => {
  await server?.stop()
  rmSync(dir, { recursive: true, force: true })
})
async function signIn(code: string, client = new Client(server), link = false) {
  const r = await client.post(link ? '/api/auth/link-social' : '/api/auth/sign-in/social', {
    provider: 'whop',
    callbackURL: '/',
    disableRedirect: true,
  })
  const result = await r.json()
  expect(r.status, JSON.stringify(result)).toBe(200)
  const url = new URL(result.url)
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  const state = url.searchParams.get('state')
  const cb = await client.get('/api/auth/callback/whop?' + new URLSearchParams({ code, state: state! }))
  expect(cb.status).toBe(302)
  expect(cb.headers.get('location')).not.toContain('error')
  return client
}
const act = (c: Client, op: string, workspaceId = '', target = '') =>
  c.req(endpoint, { method: 'POST', headers: { 'x-tondo': '1' }, body: JSON.stringify({ op, workspaceId, target }) })
async function webhook(id: string, valid = true) {
  const body = JSON.stringify({
    type: 'membership.updated',
    account_id: 'biz_test',
    data: { user: { id: 'user_Ada' }, product: { id: 'prod_team' } },
  })
  const now = new Date()
  const sig = new Webhook(secret, { format: 'raw' }).sign(id, now, body)
  return fetch(server.base + '/webhooks/whop', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(Math.floor(now.getTime() / 1000)),
      'webhook-signature': valid ? sig : 'bad',
    },
    body,
  })
}
it('protects the hosted installation and exposes the public source', async () => {
  const c = new Client(server)
  expect((await c.get('/source')).headers.get('location')).toBe('https://example.org/source')
  expect((await c.post('/api/auth/sign-up/email', {})).status).toBe(404)
  expect((await c.get('/api/canvases')).status).toBe(401)
  expect((await webhook('msg_bad', false)).status).toBe(401)
})
it('keeps solo designs private, reserves one sponsored seat and restores the same organization', async () => {
  const a = await signIn('Ada'),
    b = await signIn('Bob'),
    c = await signIn('Cara')
  const [first, repeat] = await Promise.all([a.get(endpoint), a.get(endpoint)]).then((rs) =>
    Promise.all(rs.map((r) => r.json())),
  )
  expect(first.selected, JSON.stringify(first)).toMatchObject({ capacity: 2, role: 'owner' })
  const id = first.selected.id
  expect(repeat.selected.id).toBe(id)
  expect((await (await b.get(endpoint)).json()).selected.capacity).toBe(1)
  expect((await c.get('/api/canvases')).status).toBe(403)
  for (const path of ['/api/agent-keys', '/api/mcp-connections']) {
    expect((await c.get(path)).status).toBe(403)
    expect((await new Client(server).get(path)).status).toBe(401)
  }
  expect((await a.post('/api/workspaces', { name: 'extra' })).status).toBe(403)
  expect((await a.post('/api/workspaces/' + id + '/members', { email: 'other@test.dev' })).status).toBe(403)
  const canvas = await (await a.post('/api/canvases', { name: 'Private' })).json()
  expect(canvas.workspaceId, JSON.stringify(canvas)).toBe(id)
  const url = '/api/canvases/' + canvas.id
  const instructions = url + '/orbit-instructions'
  const edit = { scope: 'organization', text: 'Studio rules', confirmShared: true }
  expect((await a.put(instructions, edit)).status).toBe(200)
  expect((await b.get(instructions)).status).toBe(403)
  const asset = await (
    await a.req(url + '/assets', { method: 'POST', headers: { 'content-type': 'text/css' }, body: 'body{color:navy}' })
  ).json()
  const path = new URL(asset.url).pathname
  const file = path.split('/').pop()!.split('.')[0]!
  expect((await new Client(server).get(path)).status).toBe(404)
  expect((await b.get(path)).status).toBe(404)
  expect((await a.get(path)).headers.get('cache-control')).toBe('private, no-store')
  const signed = await (await a.post('/api/tondo/assets', { canvasId: canvas.id, ids: [file] })).json()
  const ticketed = path + '?td_asset=' + signed[file]
  expect((await new Client(server).get(ticketed)).status).toBe(200)
  expect((await new Client(server).get(ticketed + 'x')).status).toBe(404)
  expect((await b.get(url)).ok).toBe(false)
  const attempts = await Promise.all(['user_Cara', 'user_Dan'].map((target) => act(a, 'invite', id, target)))
  expect(attempts.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 403])
  let [reservation] = (await (await a.get(endpoint)).json()).pending
  if (reservation.subject === 'user_Dan') {
    await act(a, 'cancel', id, reservation.id)
    reservation = (await (await act(a, 'invite', id, 'user_Cara')).json()).pending[0]
  }
  expect((await act(b, 'accept', id, reservation.id)).status).toBe(403)
  expect((await act(c, 'accept', id, reservation.id)).status).toBe(200)
  expect((await act(c, 'accept', id, reservation.id)).status).toBe(403)
  expect((await c.get(url)).ok).toBe(false)
  expect((await c.get(instructions)).status).toBe(403)
  expect((await act(a, 'share', id, canvas.id)).status).toBe(200)
  expect(await (await c.get(instructions)).json()).toMatchObject({ organization: { text: edit.text, canEdit: false } })
  expect((await c.put(instructions, edit)).status).toBe(403)
  expect((await c.get(url)).ok).toBe(true)
  expect((await b.get(url)).ok).toBe(false)
  const ws = new WebSocket('ws://localhost:' + server.port + '/ws', { headers: { cookie: c.header() } })
  const closed = new Promise<number>((resolve) => ws.on('close', resolve))
  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject)
    ws.on('message', () => resolve())
    ws.on('open', () =>
      ws.send(JSON.stringify({ type: 'join', canvasId: canvas.id, clientId: 'seat', name: 'Cara', kind: 'user' })),
    )
  })
  writeFileSync(products, JSON.stringify({ Ada: ['prod_solo'] }))
  expect((await act(a, 'refresh')).ok).toBe(true)
  expect((await c.get(url)).ok).toBe(false)
  expect((await c.get(instructions)).status).toBe(403)
  expect(await closed).toBe(4403)
  expect((await a.get(url)).ok).toBe(true)
  writeFileSync(products, '{}')
  expect((await webhook('msg_lapse')).status).toBe(204)
  expect((await webhook('msg_lapse')).status).toBe(204)
  expect((await a.get(url)).ok).toBe(false)
  expect((await new Client(server).get(ticketed)).status).toBe(404)
  writeFileSync(products, JSON.stringify({ Ada: ['prod_team'] }))
  expect((await (await act(a, 'refresh')).json()).selected.id).toBe(id)
  expect((await c.get(url)).ok).toBe(true)
  const member = (await (await a.get(endpoint)).json()).seats.find((s: { role: string }) => s.role === 'member')
  expect((await act(a, 'remove', id, member.id)).ok).toBe(true)
  expect((await c.get(url)).ok).toBe(false)
})
const CALLBACK = 'http://127.0.0.1:9/cb'

interface Tokens {
  access_token: string
  refresh_token: string
}

async function register(name: string): Promise<string> {
  const res = await new Client(server).post('/api/auth/mcp/register', {
    client_name: name,
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

async function requestConsent(person: Client, clientId: string) {
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'openid offline_access',
    state: 'st',
  })
  const authorize = await person.navigate(`/api/auth/mcp/authorize?${query}`)
  const page = new URL(authorize.location ?? '', server.base)
  expect(page.pathname).toBe('/oauth/consent')
  const approve = (workspaceId: string) =>
    person.post('/api/mcp-consent', {
      workspaceId,
      accept: true,
      oauth_query: page.search.slice(1),
    })
  return { verifier, approve, query: page.search.slice(1) }
}

async function connect(person: Client, clientId: string, workspaceId: string): Promise<Tokens> {
  const { verifier, approve } = await requestConsent(person, clientId)
  const approved = await approve(workspaceId)
  expect(approved.status).toBe(200)
  const callback = new URL(((await approved.json()) as { redirectURI: string }).redirectURI)
  const code = callback.searchParams.get('code')
  expect(code).toBeTruthy()
  const res = await tokenRequest({
    grant_type: 'authorization_code',
    code: code!,
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_verifier: verifier,
  })
  expect(res.status).toBe(200)
  return (await res.json()) as Tokens
}

function tokenRequest(form: Record<string, string>) {
  return fetch(`${server.base}/api/auth/mcp/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  })
}

function refresh(clientId: string, refreshToken: string) {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })
}

function mcpPing(accessToken: string, tool?: string, args: Record<string, string> = {}) {
  return fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: tool ? 'tools/call' : 'tools/list',
      ...(tool && { params: { name: tool, arguments: { agent_name: 'Codex', ...args } } }),
    }),
  })
}
it('limits agent keys and refreshed MCP grants to entitled seats', async () => {
  writeFileSync(products, JSON.stringify({ Ada: ['prod_team'], Bob: ['prod_solo'] }))
  const a = await signIn('Ada')
  const id = (await (await a.get(endpoint)).json()).selected.id
  const key = await (await a.post('/api/agent-keys', { name: 'Lesson' })).json()
  const clientId = await register('Codex')
  const token = await connect(a, clientId, id)
  expect((await mcpPing(token.access_token)).status).toBe(200)
  expect((await mcpPing(key.secret)).status).toBe(200)
  const make = await (await mcpPing(token.access_token, 'create_canvas', { name: 'Lesson 01' })).json()
  expect(make.result.isError, JSON.stringify(make).slice(0, 300)).not.toBe(true)
  const lesson = JSON.parse(make.result.content[0].text)
  const draw = await (
    await mcpPing(token.access_token, 'create_frame', {
      canvas_id: lesson.id,
      name: 'Test',
      html: '<main>Course exercise</main>',
    })
  ).json()
  expect(draw.result.isError, JSON.stringify(draw).slice(0, 300)).not.toBe(true)
  const opened = await (await a.get('/api/canvases/' + lesson.id)).json()
  expect(opened.workspaceId).toBe(id)
  expect(opened.frames[0].html).toContain('Course exercise')
  const next = await refresh(clientId, token.refresh_token)
  expect(next.status).toBe(200)
  const rotated = (await next.json()).access_token
  expect((await mcpPing(rotated)).status).toBe(200)
  writeFileSync(products, '{}')
  expect((await act(a, 'refresh')).ok).toBe(true)
  expect((await mcpPing(rotated)).status).toBe(403)
  expect((await mcpPing(key.secret)).status).toBe(403)
  writeFileSync(products, JSON.stringify({ Ada: ['prod_solo'] }))
  expect((await act(a, 'refresh').then((r) => r.json())).selected.id).toBe(id)
})
it('denies access on expired verification during an outage without prompting checkout', async () => {
  writeFileSync(products, JSON.stringify({ outage: true }))
  const visitor = await signIn('Offline')
  expect(await (await visitor.get(endpoint)).json()).toMatchObject({ unavailable: true, orgs: [] })
  expect((await visitor.get('/api/canvases')).status).toBe(503)
})
it('pins an existing agent to the original organization when a member switches studios', async () => {
  writeFileSync(products, JSON.stringify({ Eve: ['prod_solo'], Finn: ['prod_team'] }))
  const eve = await signIn('Eve'),
    finn = await signIn('Finn')
  const personal = (await (await eve.get(endpoint)).json()).selected.id
  const studio = (await (await finn.get(endpoint)).json()).selected.id
  const key = await (await eve.post('/api/agent-keys', { name: 'Personal' })).json()
  const brand = await eve.post('/api/tondo/brands/save', {
    name: 'Eve’s kit',
    visibility: 'personal',
    content: {
      colors: [],
      typography: [],
      spacing: [],
      components: [],
      logos: [],
      assets: [],
      variants: [],
      guidelines: 'Keep the studio mark clear.',
    },
  })
  expect(brand.status, await brand.clone().text()).toBe(200)
  const { id: brandId } = await brand.json()
  const reservation = (await (await act(finn, 'invite', studio, 'user_Eve')).json()).pending[0]
  await server.sql("UPDATE whop_access SET expires_at=0 WHERE subject='user_Finn'")
  const joined = await (await act(eve, 'accept', studio, reservation.id)).json()
  expect(joined.selected.id).toBe(studio)
  expect(joined.orgs).toHaveLength(2)
  const teamCanvas = await (await eve.post('/api/canvases', { name: 'Studio brief' })).json()
  expect(teamCanvas.workspaceId).toBe(studio)
  expect((await eve.get('/api/tondo/brands/versions?workspaceId=' + personal)).status).toBe(403)
  expect(await (await eve.get('/api/tondo/brands/versions')).json()).toEqual({ items: [] })
  const kits = await (await mcpPing(key.secret, 'list_brand_kits')).json()
  expect(JSON.stringify(kits)).toContain(brandId)
  const wrongScope = await (await mcpPing(key.secret, 'list_brand_kits', { workspace_id: studio })).json()
  expect(wrongScope.result.isError).toBe(true)
  const make = await (await mcpPing(key.secret, 'create_canvas', { name: 'Personal brief' })).json()
  const personalCanvas = JSON.parse(make.result.content[0].text)
  expect((await eve.get('/api/canvases/' + personalCanvas.id)).ok).toBe(false)
  const agentList = await (await mcpPing(key.secret, 'list_canvases')).json()
  expect(JSON.stringify(agentList)).toContain(personalCanvas.id)
  expect(JSON.stringify(agentList)).not.toContain(teamCanvas.id)
  expect((await act(eve, 'select', personal)).ok).toBe(true)
  expect((await eve.get('/api/canvases/' + personalCanvas.id)).ok).toBe(true)
  expect((await eve.get('/api/canvases/' + teamCanvas.id)).ok).toBe(false)
})

it('binds an explicit choice through offline refresh and requires disconnect before changing it', async () => {
  writeFileSync(products, JSON.stringify({ Iris: ['prod_solo'], Jo: ['prod_team'] }))
  const iris = await signIn('Iris')
  const jo = await signIn('Jo')
  const home = (await (await iris.get(endpoint)).json()).selected
  const studio = (await (await jo.get(endpoint)).json()).selected
  const reservation = (await (await act(jo, 'invite', studio.id, 'user_Iris')).json()).pending[0]
  expect((await (await act(iris, 'accept', studio.id, reservation.id)).json()).selected.id).toBe(studio.id)
  const personal = { id: home.id, name: home.name }
  const clientId = await register('Test agent')
  const connections = '/api/mcp-connections'
  const keys = '/api/agent-keys'
  expect((await iris.post(keys, { name: 'Invalid', workspaceId: 'other' })).status).toBe(403)
  const key = await (await iris.post(keys, { name: 'Home', workspaceId: home.id })).json()
  expect(key.organization).toEqual(personal)
  expect(await (await iris.get(keys)).json()).toEqual([
    expect.objectContaining({ organization: personal, lastUsedAt: null }),
  ])
  const request = await requestConsent(iris, clientId)
  const consent = await iris.get('/api/mcp-consent?oauth_query=' + encodeURIComponent(request.query))
  expect(await consent.json()).toEqual({
    name: 'Test agent',
    organizations: [personal, { id: studio.id, name: studio.name }],
  })
  expect((await request.approve('other')).status).toBe(403)
  const token = await connect(iris, clientId, home.id)
  expect((await (await iris.get(endpoint)).json()).selected.id).toBe(studio.id)
  expect(await (await iris.get(connections)).json()).toEqual([
    {
      clientId,
      name: 'Test agent',
      connectedAt: expect.any(Number),
      lastUsedAt: null,
      organization: personal,
      scopes: ['openid', 'offline_access'],
    },
  ])
  expect((await iris.post('/api/auth/sign-out', {})).ok).toBe(true)
  const rotated = (await (await refresh(clientId, token.refresh_token)).json()) as Tokens
  const again = await signIn('Iris')
  expect(await (await again.get(connections)).json()).toMatchObject([{ organization: personal, lastUsedAt: null }])
  const conflict = await requestConsent(again, clientId)
  expect((await conflict.approve(studio.id)).status).toBe(409)
  const made = await (await mcpPing(rotated.access_token, 'create_canvas', { name: 'Offline brief' })).json()
  const canvas = JSON.parse(made.result.content[0].text)
  expect((await again.get('/api/canvases/' + canvas.id)).ok).toBe(false)
  expect((await act(again, 'select', home.id)).ok).toBe(true)
  expect((await again.get('/api/canvases/' + canvas.id)).ok).toBe(true)
  expect((await again.delete(connections + '/' + clientId)).status).toBe(200)
  expect((await mcpPing(rotated.access_token)).status).toBe(401)
  expect((await refresh(clientId, rotated.refresh_token)).status).toBe(400)
  expect((await mcpPing(key.secret)).status).toBe(200)
  expect((await again.delete(keys + '/' + key.id)).status).toBe(200)
  expect(
    await server.sql(
      "select credential from whop_connections where user_id = (select user_id from whop_access where subject = 'user_Iris')",
    ),
  ).toEqual([])
  const reconnected = await connect(again, clientId, studio.id)
  expect(await (await again.get(connections)).json()).toMatchObject([
    { organization: { id: studio.id, name: studio.name }, lastUsedAt: null },
  ])
  expect((await mcpPing(reconnected.access_token)).status).toBe(200)

  // A suspended seat must not look authorized or fall back to the remaining studio.
  writeFileSync(products, JSON.stringify({ Iris: ['prod_solo'], Jo: ['prod_solo'] }))
  expect((await act(jo, 'refresh')).ok).toBe(true)
  expect((await mcpPing(reconnected.access_token)).status).toBe(403)
  expect(await (await again.get(connections)).json()).toMatchObject([{ clientId, organization: null }])
  expect((await again.delete(connections + '/' + clientId)).status).toBe(200)
})

it('requires membership on a password session and keeps the linked Whop identity attached', async () => {
  writeFileSync(products, JSON.stringify({ Mixed: ['prod_solo'] }))
  const mixed = await startServer({
    ...whopEnv,
    TONDO_HOSTED: 'false',
    ACCESS_PROVIDER: 'whop',
    AUTH_EMAIL_PASSWORD: 'true',
  })
  try {
    const c = new Client(mixed)
    await c.signUp('local@test.dev', 'Local')
    expect(await (await c.get(endpoint)).json()).toMatchObject({ needsWhop: true, orgs: [] })
    expect((await c.get('/api/canvases')).status).toBe(403)
    await signIn('Mixed', c, true)
    const { selected } = await (await c.get(endpoint)).json()
    expect(selected).toMatchObject({ role: 'owner' })
    expect((await c.get('/api/canvases')).status).toBe(200)
    expect((await c.post('/api/auth/disconnect-provider', { provider: 'whop', accountId: 'user_Mixed' })).status).toBe(
      403,
    )
    const login = new Client(mixed)
    expect(
      (await login.post('/api/auth/sign-in/email', { email: 'local@test.dev', password: 'password12345' })).status,
    ).toBe(200)
    expect((await (await login.get(endpoint)).json()).selected.id).toBe(selected.id)
    writeFileSync(products, '{}')
    await mixed.sql('UPDATE whop_access SET expires_at=0')
    expect((await login.get('/api/canvases')).status).toBe(403)
  } finally {
    await mixed.stop()
  }
}, 30000)

it('offers Whop independently of the membership service', async () => {
  const authOnly = await startServer({
    ACCESS_PROVIDER: 'none',
    WHOP_CLIENT_ID: 'app_test',
    NODE_OPTIONS: whopEnv.NODE_OPTIONS,
  })
  try {
    const c = await signIn('Free', new Client(authOnly))
    expect((await c.get('/api/canvases')).status).toBe(200)
    expect(await (await c.get('/api/oidc-config')).json()).toMatchObject({ whop: true })
  } finally {
    await authOnly.stop()
  }
}, 30000)

it('scopes Learn publishing and private attempts to the selected active Whop organization', async () => {
  writeFileSync(products, JSON.stringify({ Teacher: ['prod_team'], Learner: ['prod_solo'] }))
  const teacher = await signIn('Teacher')
  const learner = await signIn('Learner')
  const studio = (await (await teacher.get(endpoint)).json()).selected.id
  const personal = (await (await learner.get(endpoint)).json()).selected.id
  const catalog = '/api/tondo/learn'
  const draft = {
    slug: 'scope-fixture',
    scope: 'organization',
    course: 'Test',
    module: 'Test',
    title: 'Test',
    summary: '',
    courseOrder: 1,
    moduleOrder: 1,
    lessonOrder: 1,
    whopUrl: '',
    model: 'fixture',
    effort: 'high',
    settings: '',
    date: '2026-01-01',
    prompts: ['Test'],
    expectedElements: ['Test'],
    criteria: ['Test'],
    assets: [],
    references: [],
    template: null,
    brand: null,
  }
  expect(
    (await teacher.post(catalog + '/instructor', { draft: { ...draft, scope: 'platform' }, publish: true })).status,
  ).toBe(403)
  expect((await teacher.post(catalog + '/instructor', { draft, publish: true })).status).toBe(200)
  expect((await learner.get(catalog + '?workspaceId=' + studio)).status).toBe(403)
  expect(await (await learner.get(catalog)).json()).toMatchObject({ lessons: [] })
  const reservation = (await (await act(teacher, 'invite', studio, 'user_Learner')).json()).pending[0]
  expect((await act(learner, 'accept', studio, reservation.id)).ok).toBe(true)
  expect((await learner.get(catalog + '/instructor')).status).toBe(403)
  // The learner is also an owner in their personal studio. A stale instructor
  // form from there must not publish after switching to this sponsored seat.
  expect(
    (
      await learner.post(catalog + '/instructor?workspaceId=' + personal, {
        draft: { ...draft, slug: 'stale-form' },
        publish: true,
      })
    ).status,
  ).toBe(403)
  const start = { requestId: 'hosted', restart: false, version: 1 }
  const path = catalog + '/start/' + draft.slug
  const { canvasId } = await (await learner.post(path, start)).json()
  expect(canvasId).toBeTruthy()
  expect((await teacher.get('/api/canvases/' + canvasId)).ok).toBe(false)
  const exercise = catalog + '/canvas/' + canvasId
  expect(await (await teacher.get(exercise)).json()).toBeNull()
  expect((await act(learner, 'select', personal)).ok).toBe(true)
  expect(await (await learner.get(exercise)).json()).toBeNull()
  expect((await learner.post(path, start)).status).toBe(404)
  expect((await act(learner, 'select', studio)).ok).toBe(true)
  expect(await (await learner.post(path, start)).json()).toMatchObject({ canvasId })
  writeFileSync(products, JSON.stringify({ Learner: ['prod_solo'] }))
  await act(teacher, 'refresh')
  expect((await teacher.get(catalog)).status).toBe(403)
  expect(await (await learner.get(exercise)).json()).toBeNull()
})

it('accepts a sponsored link before purchase and limits organization changes to the right role', async () => {
  writeFileSync(products, JSON.stringify({ Lead: ['prod_team'] }))
  const lead = await signIn('Lead')
  const guest = await signIn('Guest')
  const org = (await (await lead.get(endpoint)).json()).selected.id
  const created = await (await act(lead, 'invite', org)).json()
  const token = created.pending[0].id
  expect(JSON.stringify(created.activity)).not.toContain(token)
  expect((await (await guest.get(endpoint)).json()).invitations).toEqual([])
  const preview = await (await guest.get(endpoint + '?invite=' + token)).json()
  expect(preview.invitations).toMatchObject([{ id: token, workspaceId: org }])
  expect((await guest.get('/api/canvases')).status).toBe(403)
  const joined = await (await act(guest, 'accept', org, token)).json()
  expect(joined.selected).toMatchObject({ role: 'member', id: org })
  expect(joined.pending).toBeUndefined()
  expect(joined.activity).toBeUndefined()
  expect((await act(guest, 'accept', org, token)).status).toBe(403)
  expect((await act(guest, 'rename', org, 'Forged')).status).toBe(403)
  expect((await act(guest, 'library', org, 'admins')).status).toBe(403)
  const privateCanvas = await (await guest.post('/api/canvases', { name: 'Hidden draft' })).json()
  const delivery = await (await guest.post('/api/canvases', { name: 'Delivery' })).json()
  const roster = await (await lead.get(endpoint)).json()
  expect(roster.projects).toEqual([])
  const guestId = roster.seats.find((seat: { role: string }) => seat.role === 'member').id
  expect((await act(lead, 'handoff', org, privateCanvas.id)).status).toBe(403)
  expect((await act(guest, 'handoff', org, delivery.id)).ok).toBe(true)
  expect((await act(guest, 'unshare', org, delivery.id)).status).toBe(403)
  expect((await act(lead, 'promote', org, guestId)).ok).toBe(true)
  expect((await act(guest, 'library', org, 'admins')).ok).toBe(true)
  expect((await act(guest, 'rename', org, 'Team space')).ok).toBe(true)
  expect((await act(guest, 'offer', org, guestId)).status).toBe(403)
  const personal = await (await lead.post('/api/canvases', { name: 'Owner draft' })).json()
  const offered = await (await act(lead, 'offer', org, guestId)).json()
  expect(offered.offer.userId).toBe(guestId)
  expect((await act(guest, 'takeover', org, guestId)).status).toBe(403)
  writeFileSync(products, JSON.stringify({ Lead: ['prod_team'], Guest: ['prod_team'] }))
  const taken = await (await act(guest, 'takeover', org, guestId)).json()
  expect(taken.selected).toMatchObject({ id: org, name: 'Team space', role: 'owner' })
  expect(taken.offer).toBeUndefined()
  const former = await (await lead.get(endpoint)).json()
  expect(former.orgs).toContainEqual(expect.objectContaining({ id: org, role: 'admin' }))
  expect(former.projects).toMatchObject([
    { id: delivery.id, mine: false },
    { id: personal.id, mine: true },
  ])
  expect(taken.projects).toContainEqual(expect.objectContaining({ id: delivery.id, mine: true }))
  expect((await guest.get('/api/canvases/' + personal.id)).ok).toBe(false)
  expect(JSON.stringify(former.activity)).not.toContain('Hidden draft')
  expect((await lead.get('/api/canvases/' + privateCanvas.id)).ok).toBe(false)
})

it('scopes templates to the selected organization and keeps student assets and canvases private', async () => {
  writeFileSync(products, JSON.stringify({ Publisher: ['prod_team'], Outsider: ['prod_solo'] }))
  const owner = await signIn('Publisher')
  const student = await signIn('Student')
  const outsider = await signIn('Outsider')
  const workspaceId = (await (await owner.get(endpoint)).json()).selected.id
  const reservation = (await (await act(owner, 'invite', workspaceId, 'user_Student')).json()).pending[0]
  expect((await act(student, 'accept', workspaceId, reservation.id)).status).toBe(200)
  const source = await (await owner.post('/api/canvases', { name: 'Private course file' })).json()
  const url = '/api/canvases/' + source.id
  const root = '/api/tondo/templates'
  expect((await owner.get('/api/community')).status).toBe(404)
  expect((await owner.put(url + '/publish', { category: 'other' })).status).toBe(404)
  expect((await owner.get(url + '/community-components/listing')).status).toBe(404)
  const asset = await (
    await owner.req(url + '/assets', {
      method: 'POST',
      headers: { 'content-type': 'text/css' },
      body: 'body{color:navy}',
    })
  ).json()
  const path = new URL(asset.url).pathname
  const frame = await (
    await owner.post(url + '/frames', {
      name: 'Exercise',
      html: '<link rel="stylesheet" href="' + asset.url + '"><main>Lesson</main>',
    })
  ).json()
  const publish = {
    canvasId: source.id,
    name: 'Course',
    description: '',
    tags: [],
    category: '',
    cover: null,
    visibility: 'organization',
  }
  expect((await owner.post(root, { ...publish, visibility: 'platform' })).status).toBe(403)
  expect((await student.post(root, publish)).status).toBe(403)
  const response = await owner.post(root, publish)
  const template = await response.json()
  expect(response.status, JSON.stringify(template)).toBe(200)
  const catalog = await (await student.get(root)).json()
  expect(catalog.items).toMatchObject([{ id: template.id, version: 1, canPublish: false, frames: ['Exercise'] }])
  for (const secret of [source.id, frame.id, path]) expect(JSON.stringify(catalog)).not.toContain(secret)
  expect((await outsider.get(root + '?workspaceId=' + workspaceId)).status).toBe(403)
  expect((await student.get(root + '/source/' + source.id)).status).toBe(403)
  const preview = root + '/' + template.id + '/1/preview'
  expect((await outsider.get(preview)).status).toBe(404)
  const review = await (await student.get(preview)).json()
  expect(review).toMatchObject({ canCopy: true, frames: [{ name: 'Exercise' }] })
  for (const secret of [source.id, frame.id, path]) expect(JSON.stringify(review)).not.toContain(secret)
  const input = { template: { id: template.id, version: 1 }, name: 'My exercise', requestId: 'lesson-1' }
  expect((await outsider.post(root + '/instantiate', input)).status).toBe(404)
  const launch = await student.post(root + '/instantiate', input)
  const answer = await launch.json()
  expect(launch.status, JSON.stringify(answer)).toBe(200)
  const copyUrl = '/api/canvases/' + answer.canvasId
  const copy = await (await student.get(copyUrl)).json()
  expect(copy).toMatchObject({ workspaceId, name: 'My exercise' })
  expect((await owner.get(copyUrl)).ok).toBe(false)
  expect((await student.get(path)).status).toBe(404)
  const local = copy.frames[0].html.match(/\/a\/[\w-]+\.css/)?.[0]
  expect(local).toBeTruthy()
  expect(local).not.toBe(path)
  expect(await (await student.get(local)).text()).toBe('body{color:navy}')
  expect((await owner.get(local)).status).toBe(404)

  // Platform authorization is independent of organization ownership.
  await server.sql(`UPDATE "user" SET role='admin' WHERE lower(email)='publisher@test.dev'`)
  const global = await owner.post(root, { ...publish, visibility: 'platform' })
  const course = await global.json()
  expect(global.status, JSON.stringify(course)).toBe(200)
  const versions = await (await outsider.get(root + '/versions')).json()
  expect(versions.items).toEqual([{ id: course.id, version: 1, visibility: 'platform', name: publish.name }])
  const publicCopy = await outsider.post(root + '/instantiate', { ...input, template: { id: course.id, version: 1 } })
  expect(publicCopy.status).toBe(200)
  const privateUrl = '/api/canvases/' + (await publicCopy.json()).canvasId
  expect((await outsider.get(privateUrl)).ok).toBe(true)
  expect((await owner.get(privateUrl)).ok).toBe(false)
  expect((await student.get(privateUrl)).ok).toBe(false)

  const member = (await (await owner.get(endpoint)).json()).seats.find(
    (seat: { role: string }) => seat.role === 'member',
  )
  expect((await act(owner, 'remove', workspaceId, member.id)).ok).toBe(true)
  expect((await student.get(preview)).status).toBe(403)
  expect((await student.post(root + '/instantiate', input)).status).toBe(403)
})
