import { hostedConfig, subjectPattern } from './config.ts'
import { Webhook } from 'standardwebhooks'

const base = 'https://api.whop.com'
async function whop(path: string, options: RequestInit) {
  const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(6000), redirect: 'error' })
  if (!response.ok) throw new Error(`Whop returned ${response.status}`)
  return (await response.json()) as Record<string, unknown>
}

export function whopProvider() {
  const { clientId } = hostedConfig()!
  return {
    providerId: 'whop',
    clientId,
    name: 'Whop',
    pkce: true,
    authorizationUrl: base + '/oauth/authorize',
    tokenUrl: base + '/oauth/token',
    scopes: ['openid', 'profile', 'email'],
    async getToken({ code, redirectURI, codeVerifier }: { code: string; redirectURI: string; codeVerifier?: string }) {
      if (!codeVerifier) throw new Error('Missing PKCE verifier')
      const result = await whop('/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: redirectURI,
          code_verifier: codeVerifier,
        }),
      })
      if (typeof result.access_token !== 'string' || !result.access_token) throw new Error('No Whop access token')
      return { accessToken: result.access_token }
    },
    async getUserInfo({ accessToken }: { accessToken?: string }) {
      if (!accessToken) return null
      const p = await whop('/oauth/userinfo', { headers: { authorization: 'Bearer ' + accessToken } })
      if (
        typeof p.sub !== 'string' ||
        !subjectPattern.test(p.sub) ||
        typeof p.email !== 'string' ||
        p.email_verified !== true
      )
        return null
      return {
        id: p.sub,
        sub: p.sub,
        email: p.email,
        emailVerified: true,
        name:
          typeof p.name === 'string' && p.name.trim()
            ? p.name
            : typeof p.preferred_username === 'string'
              ? p.preferred_username
              : 'Member',
      }
    },
  }
}
export async function checkProducts(subject: string) {
  if (!subjectPattern.test(subject)) throw new Error('Invalid Whop subject')
  const { apiKey, products } = hostedConfig()!
  const results = await Promise.all(
    [...products].map(async ([product, capacity]) => {
      const result = await whop('/api/v1/users/' + subject + '/access/' + product, {
        headers: { authorization: 'Bearer ' + apiKey },
      })
      if (typeof result.has_access !== 'boolean') throw new Error('Invalid Whop decision')
      return result.has_access ? { product, capacity } : null
    }),
  )
  return results.filter((r) => r !== null).sort((a, b) => b.capacity - a.capacity)[0] ?? { product: null, capacity: 0 }
}
export function eventSubject(raw: Buffer, headers: Record<string, string>) {
  const cfg = hostedConfig()!
  const event = new Webhook(cfg.webhookSecret, { format: 'raw' }).verify(raw, headers) as {
    type?: string
    account_id?: string
    company_id?: string
    data?: { product?: { id?: string }; user?: { id?: string } }
  }
  if ((event.account_id ?? event.company_id) !== cfg.accountId || !event.type?.startsWith('membership.')) return null
  const subject = event.data?.user?.id
  if (!subject || !subjectPattern.test(subject) || !cfg.products.has(event.data?.product?.id ?? '')) return null
  return subject
}
