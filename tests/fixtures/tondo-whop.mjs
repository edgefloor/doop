import process from 'node:process'
const { URL, Headers, Response } = globalThis
// Loaded only by the child test server. Keep Better Auth, PKCE, cookies and Postgres real.
import { readFileSync } from 'node:fs'
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input)
  if (url.hostname !== 'api.whop.com') return realFetch(input, init)
  if (url.pathname === '/oauth/token') {
    const body = JSON.parse(init.body)
    if (!body.code_verifier || body.client_id !== 'app_test' || !body.redirect_uri.endsWith('/api/auth/callback/whop'))
      return new Response(null, { status: 400 })
    return Response.json({ access_token: body.code })
  }
  const bearer = new Headers(init.headers).get('authorization')?.replace(/^Bearer /, '')
  if (url.pathname === '/oauth/userinfo')
    return Response.json({ sub: 'user_' + bearer, name: bearer, email: bearer + '@test.dev', email_verified: true })
  const match = url.pathname.match(/^\/api\/v1\/users\/user_(\w+)\/access\/(prod_\w+)$/)
  if (!match || bearer !== 'test-api-key') return new Response(null, { status: 403 })
  const products = JSON.parse(readFileSync(process.env.TEST_WHOP_DATA, 'utf8'))
  if (products.outage) return new Response(null, { status: 503 })
  return Response.json({ has_access: products[match[1]]?.includes(match[2]) ?? false })
}
