import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { McpConnectionInfo } from '../shared/agentConnections.ts'
import { Client, sharedServer, type Server } from './harness.ts'

/* People could not see or sign out the MCP clients they approved over OAuth,
   so a copied token file stayed valid until its refresh token expired. */

let server: Server

beforeAll(async () => {
  server = await sharedServer()
}, 70_000)

afterAll(() => server?.stop())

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
    const res = await person.post('/api/mcp-consent', { accept: true, oauth_query: callback.search.slice(1) })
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

function mcpPing(accessToken: string) {
  return fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
}

async function connections(person: Client): Promise<McpConnectionInfo[]> {
  const res = await person.get('/api/mcp-connections')
  expect(res.status).toBe(200)
  return (await res.json()) as McpConnectionInfo[]
}

describe('connected agents', () => {
  it('lists the clients a person approved, with when each last called /mcp', async () => {
    const person = await new Client(server).signUp('connected-list@test.dev', 'Lister')
    const claude = await register('Claude Code (tondo)')
    const cursor = await register('Cursor')
    const tokens = await connect(person, claude)
    await connect(person, cursor)

    const before = await connections(person)
    expect(before.map((c) => c.name).sort()).toEqual(['Claude Code (tondo)', 'Cursor'])

    expect(before.find((c) => c.clientId === claude)).toEqual({
      name: 'Claude Code (tondo)',
      clientId: claude,
      scopes: ['openid', 'offline_access'],
      organization: null,
      connectedAt: expect.any(Number),
      lastUsedAt: null,
    })
    const rotated = (await (await refresh(claude, tokens.refresh_token)).json()) as Tokens
    expect((await connections(person)).find((c) => c.clientId === claude)?.lastUsedAt).toBeNull()
    expect((await mcpPing(rotated.access_token)).status).toBe(200)
    await expect
      .poll(async () => (await connections(person)).find((c) => c.clientId === claude)!.lastUsedAt)
      .toBeTypeOf('number')
    const used = (await connections(person)).find((c) => c.clientId === claude)
    expect((await refresh(claude, rotated.refresh_token)).status).toBe(200)
    expect((await connections(person)).find((c) => c.clientId === claude)).toEqual(used)

    /* nobody else sees them */
    const stranger = await new Client(server).signUp('connected-stranger@test.dev', 'Stranger')
    expect(await connections(stranger)).toEqual([])
  })

  it('reports only live grants when an expired token and old approval had broader scopes', async () => {
    const person = await new Client(server).signUp('connected-scopes@test.dev', 'Scoped')
    const clientId = await register('Scoped Agent')
    const tokens = await connect(person, clientId)
    await server.sql(`update oauth_opaque_access_token set expires_at = '2000-01-01', scopes = array['email']
      where client_id = '${clientId}'`)
    await server.sql(`update oauth_client_consent set scopes = array['email', 'profile', 'openid', 'offline_access']
      where client_id = '${clientId}'`)
    expect(await connections(person)).toMatchObject([
      { clientId, scopes: ['openid', 'offline_access'], lastUsedAt: null },
    ])
    expect((await person.delete('/api/mcp-connections/' + clientId)).status).toBe(200)
    expect((await refresh(clientId, tokens.refresh_token)).status).toBe(400)
  })

  it('disconnecting signs the client out at once and asks for consent again', async () => {
    const person = await new Client(server).signUp('connected-cut@test.dev', 'Cutter')
    const other = await new Client(server).signUp('connected-keep@test.dev', 'Keeper')
    const clientId = await register('Leaky Agent')
    const tokens = await connect(person, clientId)
    const unrelated = await connect(person, await register('Other Agent'))
    const othersTokens = await connect(other, clientId)
    expect((await mcpPing(tokens.access_token)).status).toBe(200)

    expect((await person.delete(`/api/mcp-connections/${encodeURIComponent(clientId)}`)).status).toBe(200)

    expect((await mcpPing(tokens.access_token)).status).toBe(401)
    expect((await refresh(clientId, tokens.refresh_token)).status).toBe(400)
    expect((await connections(person)).map((client) => client.name)).toEqual(['Other Agent'])
    expect((await mcpPing(unrelated.access_token)).status).toBe(200)
    /* the same client on someone else's account keeps working */
    expect((await mcpPing(othersTokens.access_token)).status).toBe(200)

    /* a second disconnect finds nothing; reconnecting shows the consent page */
    expect((await person.delete(`/api/mcp-connections/${encodeURIComponent(clientId)}`)).status).toBe(404)
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: CALLBACK,
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'S256',
      scope: 'openid offline_access',
    })
    const again = await person.navigate(`/api/auth/mcp/authorize?${query}`)
    expect(new URL(again.location ?? '', server.base).pathname).toBe('/oauth/consent')
  })

  it("will not disconnect another person's client", async () => {
    const owner = await new Client(server).signUp('connected-owner@test.dev', 'Owner')
    const intruder = await new Client(server).signUp('connected-intruder@test.dev', 'Intruder')
    const clientId = await register('Owned Agent')
    const tokens = await connect(owner, clientId)

    expect((await intruder.delete(`/api/mcp-connections/${encodeURIComponent(clientId)}`)).status).toBe(404)
    expect((await mcpPing(tokens.access_token)).status).toBe(200)
  })
})
