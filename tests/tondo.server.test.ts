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
  expect((await a.post('/api/workspaces', { name: 'extra' })).status).toBe(403)
  expect((await a.post('/api/workspaces/' + id + '/members', { email: 'other@test.dev' })).status).toBe(403)
  const canvas = await (await a.post('/api/canvases', { name: 'Private' })).json()
  expect(canvas.workspaceId, JSON.stringify(canvas)).toBe(id)
  const url = '/api/canvases/' + canvas.id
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
  expect((await act(a, 'share', id, canvas.id)).status).toBe(200)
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

/** Runs the whole browser flow for `person`: authorize, approve, trade the code. */
async function connect(person: Client, clientId: string): Promise<Tokens> {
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
  let callback = new URL(authorize.location ?? '', server.base)
  if (callback.pathname === '/oauth/consent') {
    const res = await person.post('/api/mcp-consent', {
      workspaceId: (await (await person.get(endpoint)).json()).selected.id,
      accept: true,
      oauth_query: callback.search.slice(1),
    })
    callback = new URL(((await res.json()) as { redirectURI: string }).redirectURI)
  }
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
  const token = await connect(a, clientId)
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
  const reservation = (await (await act(finn, 'invite', studio, 'user_Eve')).json()).pending[0]
  await server.sql("UPDATE whop_access SET expires_at=0 WHERE subject='user_Finn'")
  const joined = await (await act(eve, 'accept', studio, reservation.id)).json()
  expect(joined.selected.id).toBe(studio)
  expect(joined.orgs).toHaveLength(2)
  const teamCanvas = await (await eve.post('/api/canvases', { name: 'Studio brief' })).json()
  expect(teamCanvas.workspaceId).toBe(studio)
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
