import { env } from '../env.ts'

export const subjectPattern = /^user_[a-zA-Z0-9]+$/
export function productSeats(value: string) {
  const products = new Map<string, number>()
  for (const entry of value.split(',')) {
    const match = /^(prod_[a-zA-Z0-9]+):([1-9]\d{0,3})$/.exec(entry.trim())
    if (!match || products.has(match[1]!)) throw new Error('WHOP_PRODUCTS requires unique prod_ID:seats entries')
    products.set(match[1]!, Number(match[2]))
  }
  return products
}

export function hostedConfig() {
  if (!env.TONDO_HOSTED) return null
  const {
    WHOP_CLIENT_ID: clientId,
    WHOP_API_KEY: apiKey,
    WHOP_ACCOUNT_ID: accountId,
    WHOP_WEBHOOK_SECRET: webhookSecret,
    WHOP_JOIN_URL: join,
    WHOP_MANAGE_URL: manage,
    TONDO_SOURCE_URL: source,
    TONDO_SUPPORT_URL: support,
  } = env
  if (
    !clientId ||
    !apiKey ||
    !accountId ||
    !webhookSecret?.startsWith('ws_') ||
    !join ||
    !manage ||
    !source ||
    !support ||
    !env.WHOP_PRODUCTS
  )
    throw new Error('Incomplete TONDO_HOSTED configuration. See .env.example for the required Whop and Tondo settings.')
  for (const url of [join, manage, source, support]) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      throw new Error('Hosted links require public HTTPS URLs')
  }
  if (env.DURABLE_ACTORS_CONTROL_PLANE_URL) throw new Error('Hosted membership requires the built-in realtime server')
  if (env.isProduction && !env.SECRETS_ENCRYPTION_KEYS.length)
    throw new Error('Set SECRETS_ENCRYPTION_KEYS to protect member credentials')
  if (env.STRIPE_SECRET_KEY) throw new Error('Unset STRIPE_SECRET_KEY when billing through Whop')
  if (
    env.isProduction &&
    (!env.BETTER_AUTH_URL.startsWith('https://') || env.BETTER_AUTH_SECRET === 'change-me-please-not-for-production')
  )
    throw new Error('Tondo requires an HTTPS origin and a private auth secret')
  return {
    clientId,
    apiKey,
    accountId,
    webhookSecret,
    products: productSeats(env.WHOP_PRODUCTS),
    links: { join, manage, source, support },
  }
}
