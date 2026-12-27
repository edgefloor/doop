import { z } from 'zod'
import { whopProvider } from './tondo/whop.ts'
import { env } from './env.ts'
import { betterAuth } from 'better-auth'
import { APIError, getIP, createAuthEndpoint, freshSessionMiddleware } from 'better-auth/api'
import { fromNodeHeaders } from 'better-auth/node'
import type { IncomingHttpHeaders } from 'node:http'
import type { GithubProfile } from 'better-auth/social-providers'
import { eq, inArray, or, isNull, ne, and, sql } from 'drizzle-orm'
import { admin, genericOAuth, oneTimeToken, type GenericOAuthConfig } from 'better-auth/plugins'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { db } from './db/index.ts'
import * as authSchema from './db/auth-schema.ts'
import { store } from './store.ts'
import * as demo from './demo.ts'
import { mailerConfigured, sendMail } from './mailer.ts'
import { acceptInvites, joinDefaultWorkspace } from './workspaces.ts'
import { canvasesFor } from './access.ts'
import { getInstanceSettings } from './instanceSettings.ts'
import { purgeUserData } from './accountDeletion.ts'
import { mcpOAuthPlugins, ssoRedirectUri } from './mcpOAuth.ts'
import { createHash } from 'node:crypto'
import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose'
import { revokeUserActorAccess } from './actorFrames.ts'
import { CANVAS_ACTORS, featureFlags } from './featureFlags.ts'
import {
  announceEmailChange,
  completedEmailChange,
  confirmationMail,
  emailChangeGuard,
  readEmailChange,
  verificationMail,
  withLanding,
} from './emailChange.ts'

/** canvas-actors: canvases an account being deleted could reach, kept from before
 *  its data is purged until the delete hook revokes their actor sockets */
const deletingReach = new Map<string, string[]>()

/**
 * better-auth on our own database: email/password + cookie sessions now;
 * the MCP OAuth plugin (agent identity) lands on top of this instance later.
 */

/**
 * Who gets the admin role, by email. Ids can't do this job: on a fresh
 * deploy nobody has an id until they sign up, which would mean a redeploy
 * to name the first admin. Emails are known in advance, so this reconciles
 * into user.role at signup and at boot, and everything downstream — this
 * plugin's own ban/impersonate endpoints included — reads only the role.
 *
 * Deliberately one-way: dropping an email here does not demote anyone.
 * Demotion is an explicit setRole, so there's an actor behind it.
 */
const ADMIN_EMAILS = env.ADMIN_EMAILS.map((s) => s.toLowerCase())

/** Empty means public signup; otherwise only exact email domains may register. */
const SIGNUP_EMAIL_DOMAINS = env.SIGNUP_EMAIL_DOMAINS.map((s) => s.toLowerCase().replace(/^@/, '')).filter(Boolean)

/**
 * Whether an unverified account may sign in. Set REQUIRE_EMAIL_VERIFICATION
 * to "false" to let people use tondo the moment they sign up — fewer people
 * fall out of the funnel at a "check your inbox" screen, at the cost of
 * letting anyone hold an address they don't own.
 *
 * The verification email still goes out either way: it becomes optional
 * rather than absent, which keeps the ADMIN_EMAILS path below intact. An
 * admin-to-be clicks the link once; nobody else has to.
 */
const REQUIRE_VERIFICATION = mailerConfigured && env.REQUIRE_EMAIL_VERIFICATION

/**
 * An email address only identifies someone once they have PROVEN they own it.
 * Without SMTP nothing can ever be verified and signup is open (see
 * requireEmailVerification below), so an unguarded ADMIN_EMAILS would hand
 * the admin role to whoever signs up with the address first — a stranger can
 * type your email as easily as you can. Outside development we therefore
 * refuse to promote at all rather than promote an unproven claim.
 */
function mayPromote(user: { email: string; emailVerified: boolean }): boolean {
  if (!ADMIN_EMAILS.includes(user.email.toLowerCase())) return false
  if (user.emailVerified) return true
  if (mailerConfigured) return false // verification is possible — wait for it
  return !env.isProduction
}

function defaultWorkspaceId(): string | null {
  return getInstanceSettings().defaultWorkspaceId
}

async function promote(userId: string, email: string): Promise<void> {
  await db.update(authSchema.user).set({ role: 'admin' }).where(eq(authSchema.user.id, userId))
  console.log(`⟡ admin             ${email}`)
}

/** Promote listed users who already exist. Idempotent; runs at boot. */
export async function syncAdmins(): Promise<void> {
  if (!ADMIN_EMAILS.length) return
  if (!mailerConfigured && env.isProduction) {
    console.warn(
      '⚠ ADMIN_EMAILS is set but no SMTP is configured, so email ownership cannot be verified and nobody will be promoted. Configure SMTP_HOST, or set the admin role directly in the database.',
    )
    return
  }
  /* lower() on both sides: the signup path compares case-insensitively, and
     an admin who silently isn't one because their address was capitalised is
     the kind of bug nobody thinks to look for */
  const candidates = await db
    .select({ id: authSchema.user.id, email: authSchema.user.email, emailVerified: authSchema.user.emailVerified })
    .from(authSchema.user)
    .where(
      and(
        inArray(sql`lower(${authSchema.user.email})`, ADMIN_EMAILS),
        /* role is NULL on accounts created before the admin plugin landed,
           and `NULL != 'admin'` is NULL — not true — so isNull is required
           or exactly the pre-existing accounts this exists for are skipped */
        or(isNull(authSchema.user.role), ne(authSchema.user.role, 'admin')),
      ),
    )
  for (const u of candidates) {
    if (mayPromote(u)) await promote(u.id, u.email)
    /* Say why, rather than leaving an operator staring at a missing Admin
       button. Common once verification is optional: the account is fine,
       it just never clicked the link. */
    else console.warn(`⚠ ${u.email} is in ADMIN_EMAILS but its email is unverified — not promoted`)
  }
}

interface OidcConfig {
  issuer: string
  clientId: string
  clientSecret: string
  scopes: string[]
  providerName: string
}

/**
 * Env-gated SSO against an external OIDC provider (Zitadel, Okta, Authentik,
 * Keycloak, ...). All three of OIDC_ISSUER/OIDC_CLIENT_ID/OIDC_CLIENT_SECRET
 * must be set together to enable it — a partial set is almost certainly a
 * misconfiguration, not a valid state, so it throws rather than silently
 * running with SSO half-on.
 */
export function loadOidcConfig(): OidcConfig | null {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_SCOPES, OIDC_PROVIDER_NAME } = env
  const setCount = [OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET].filter(Boolean).length
  if (setCount === 0) return null
  if (setCount < 3) {
    throw new Error('OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET must all be set together to enable SSO')
  }
  return {
    issuer: OIDC_ISSUER!,
    clientId: OIDC_CLIENT_ID!,
    clientSecret: OIDC_CLIENT_SECRET!,
    scopes: (OIDC_SCOPES || 'openid email profile').split(/[,\s]+/).filter(Boolean),
    providerName: OIDC_PROVIDER_NAME || 'SSO',
  }
}

/** What the login page is allowed to know: whether SSO exists and what to call it. Never the secret. */
export function oidcPublicConfig(): { enabled: boolean; displayName?: string } {
  const config = loadOidcConfig()
  return config ? { enabled: true, displayName: config.providerName } : { enabled: false }
}

interface OAuthClient {
  clientId: string
  clientSecret: string
}

/**
 * The <PREFIX>_CLIENT_ID / <PREFIX>_CLIENT_SECRET pair behind each social
 * provider. Same all-or-nothing rule as loadOidcConfig: both set enables
 * the provider, neither leaves it off, and a half-set pair refuses to boot
 * rather than showing a button that can never complete.
 */
function loadOAuthClient(prefix: 'GOOGLE' | 'MICROSOFT' | 'APPLE' | 'GITHUB', label: string): OAuthClient | null {
  const clientId = env[`${prefix}_CLIENT_ID`]
  const clientSecret = env[`${prefix}_CLIENT_SECRET`]
  const setCount = [clientId, clientSecret].filter(Boolean).length
  if (setCount === 0) return null
  if (setCount < 2) {
    throw new Error(`${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET must both be set to enable ${label} sign-in`)
  }
  return { clientId: clientId!, clientSecret: clientSecret! }
}

/** Env-gated "Sign in with Google", alongside email/password and OIDC SSO. */
export function loadGoogleConfig(): OAuthClient | null {
  return loadOAuthClient('GOOGLE', 'Google')
}

interface MicrosoftConfig extends OAuthClient {
  /** Entra tenant: `common` (any Microsoft account, the default), `organizations`, `consumers`, or a tenant id. */
  tenantId: string
}

/**
 * Env-gated "Sign in with Microsoft" (Entra ID / personal Microsoft
 * accounts). MICROSOFT_TENANT_ID narrows who may sign in: leave it at
 * `common` for a public instance, set your tenant id to make the button an
 * org-only door.
 */
export function loadMicrosoftConfig(): MicrosoftConfig | null {
  const client = loadOAuthClient('MICROSOFT', 'Microsoft')
  return client && { ...client, tenantId: env.MICROSOFT_TENANT_ID }
}

/**
 * Env-gated "Sign in with GitHub": an OAuth app's client pair. Unrelated to
 * the GITHUB_APP_* set, which is the GitHub App that imports repositories.
 */
export function loadGithubConfig(): OAuthClient | null {
  return loadOAuthClient('GITHUB', 'GitHub')
}

interface GithubIdentity {
  id: string
  name: string
  email: string | null
  emailVerified: boolean
  image: string | undefined
  /** GitHub's own `/user` answer, as better-auth stores nothing of it but hands it to hooks */
  profile: Record<string, unknown>
}

interface GithubEmail {
  email: string
  primary: boolean
  verified: boolean
}

/* Where a GitHub sign-in reads the profile: github.com's own API, whatever
   GITHUB_API_URL says. better-auth takes the token from github.com (its
   authorize and token endpoints are fixed), and a github.com token must not
   travel to the host an operator pointed the repository importer at. Only the
   test suite passes another. */
const GITHUB_SIGN_IN_API = 'https://api.github.com'
const GITHUB_SIGN_IN_TIMEOUT_MS = 10_000

async function githubJson(url: string, accessToken: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Tondo',
    },
    signal: AbortSignal.timeout(GITHUB_SIGN_IN_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${new URL(url).pathname}`)
  return res.json()
}

/**
 * Who a GitHub access token belongs to. `/user` only carries the address a
 * person chose to show on their profile (often none), and never says whether
 * it is verified, so the address comes from `/user/emails` (the `user:email`
 * scope): the primary one, which is where GitHub itself sends their mail,
 * with its `verified` flag, or failing that a verified one. The public
 * profile address is never used: an account made under it would keep it for
 * good, since later sign-ins match on the GitHub account id.
 *
 * Null when either read fails (a refused token, a rate limit, an outage, a
 * stalled connection), which better-auth turns into a redirect back to the
 * sign-in page; half an identity is not signed in.
 */
export async function fetchGithubIdentity(
  accessToken: string,
  apiUrl = GITHUB_SIGN_IN_API,
): Promise<GithubIdentity | null> {
  let profile: Record<string, unknown>
  let emails: GithubEmail[]
  try {
    const [user, listed] = await Promise.all([
      githubJson(`${apiUrl}/user`, accessToken),
      githubJson(`${apiUrl}/user/emails?per_page=100`, accessToken),
    ])
    if (typeof user !== 'object' || user === null || !Array.isArray(listed)) return null
    profile = user as Record<string, unknown>
    emails = listed as GithubEmail[]
  } catch (error) {
    console.error('GitHub sign-in could not read the profile:', error)
    return null
  }
  if (typeof profile.id !== 'number' && typeof profile.id !== 'string') return null

  const chosen = emails.find((entry) => entry.primary) ?? emails.find((entry) => entry.verified)
  const login = typeof profile.login === 'string' ? profile.login : ''
  return {
    id: String(profile.id),
    name: (typeof profile.name === 'string' && profile.name) || login,
    email: chosen?.email ?? null,
    emailVerified: chosen?.verified === true,
    image: typeof profile.avatar_url === 'string' ? profile.avatar_url : undefined,
    profile,
  }
}

export interface AppleConfig {
  /** Services ID + client-secret JWT: the browser "Sign in with Apple" button. Null on a native-only setup. */
  web: OAuthClient | null
  /** The iOS app's bundle id: identity tokens it obtains natively carry it as their audience. */
  appBundleIdentifier: string | null
}

/**
 * Env-gated "Sign in with Apple". Two halves, each optional on its own:
 * APPLE_CLIENT_ID / APPLE_CLIENT_SECRET (all-or-nothing, like the other
 * pairs) put the button on the web login page; APPLE_APP_BUNDLE_IDENTIFIER
 * lets the iOS app sign in with the identity token it gets from the native
 * Sign in with Apple sheet (POST /api/auth/sign-in/social with idToken),
 * which Apple issues for the bundle id rather than the Services ID.
 */
export function loadAppleConfig(): AppleConfig | null {
  const web = loadOAuthClient('APPLE', 'Apple')
  const appBundleIdentifier = env.APPLE_APP_BUNDLE_IDENTIFIER ?? null
  if (!web && !appBundleIdentifier) return null
  return { web, appBundleIdentifier }
}

const APPLE_ISSUER = 'https://appleid.apple.com'

/**
 * Verifies an identity token from the iOS app's native Sign in with Apple
 * sheet: Apple's signature (keys from APPLE_JWKS_URL, cached by jose),
 * Apple as issuer, the app's bundle id as audience, at most an hour old,
 * and the nonce the app says it used — Apple stores its SHA-256 in the
 * token, so either the hash or (should Apple ever pass it through) the raw
 * value matches. A token carrying a nonce the app did not claim is refused
 * too: that is a token minted for some other sign-in.
 *
 * Owned here rather than left to better-auth's built-in check (which does
 * the same, against a hardcoded key URL) so the suite can stand up its own
 * keys and drive the real endpoint; see tests/appleSignIn.server.test.ts.
 */
function appleIdentityTokenVerifier(
  audience: string,
  jwksUrl = env.APPLE_JWKS_URL,
): (token: string, nonce: string | undefined) => Promise<boolean> {
  const keys = createRemoteJWKSet(new URL(jwksUrl))
  return async (token, nonce) => {
    try {
      const { payload } = await jwtVerify(token, keys, { issuer: APPLE_ISSUER, audience, maxTokenAge: '1h' })
      const claimed = typeof payload.nonce === 'string' ? payload.nonce : undefined
      if (claimed === undefined && nonce === undefined) return true
      if (claimed === undefined || nonce === undefined) return false
      return claimed === nonce || claimed === createHash('sha256').update(nonce).digest('hex')
    } catch {
      return false
    }
  }
}

/** Everything the login page needs to render its provider buttons. Never a secret. */
export function loginProvidersConfig(): {
  enabled: boolean
  displayName?: string
  google: boolean
  microsoft: boolean
  github: boolean
  /** browser "Sign in with Apple" */
  apple: boolean
  /** the iOS app's native Sign in with Apple */
  appleNative: boolean
} {
  const apple = loadAppleConfig()
  return {
    ...oidcPublicConfig(),
    google: loadGoogleConfig() !== null,
    microsoft: loadMicrosoftConfig() !== null,
    github: loadGithubConfig() !== null,
    apple: apple?.web != null,
    appleNative: apple?.appBundleIdentifier != null,
  }
}

/**
 * SIGNUP_EMAIL_DOMAINS, enforced where every sign-up path converges — the
 * user row's creation — rather than on the email/password endpoint alone,
 * so an OAuth provider (Google, SSO) can't walk around the allowlist with
 * an address it would have rejected typed in. The email endpoint returns
 * the thrown error as a plain 400; the OAuth callback (one for social and
 * generic providers alike, as of better-auth 1.7.29) redirects back to /auth
 * with ?error=<code>&error_description=<message>, and only for an error that
 * carries a code: one without is answered as a bare 400 in the middle of the
 * provider round trip. AuthPage.tsx shows the description.
 */
function assertSignupDomainAllowed(email: string): void {
  if (!SIGNUP_EMAIL_DOMAINS.length) return
  const lowered = email.toLowerCase()
  const domain = lowered.slice(lowered.lastIndexOf('@') + 1)
  if (SIGNUP_EMAIL_DOMAINS.includes(domain)) return
  throw new APIError('BAD_REQUEST', {
    code: 'SIGNUP_RESTRICTED',
    message: `Sign up is restricted to ${SIGNUP_EMAIL_DOMAINS.map((d) => `@${d}`).join(', ')} email addresses.`,
  })
}

/* Which request header holds the client IP, for Better Auth's per-client rate limits.
   Unset, it reads only a single-hop X-Forwarded-For; behind a proxy that adds hops
   (Fly, Cloudflare, Railway) it finds no IP and every visitor shares one bucket.
   Lowercased: getIP also takes a plain headers object, whose lookup is case-sensitive. */
export function loadIpAddressConfig() {
  const ipAddressHeaders = env.AUTH_IP_HEADERS.map((h) => h.toLowerCase())
  const trustedProxies = env.AUTH_TRUSTED_PROXIES
  if (ipAddressHeaders.length === 0 && trustedProxies.length === 0) return null
  return {
    ...(ipAddressHeaders.length > 0 && { ipAddressHeaders }),
    ...(trustedProxies.length > 0 && { trustedProxies }),
  }
}

function oidcProvider(oidc: OidcConfig): GenericOAuthConfig {
  return {
    providerId: 'oidc',
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    discoveryUrl: `${oidc.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
    scopes: oidc.scopes,
    pkce: true,
    requireIdTokenVerification: true,
    redirectURI: ssoRedirectUri('oidc'),
    // Better Auth verifies the ID token against discovery. Also require a token
    // and match its issuer to the configured one, even for UserInfo profiles.
    accountSubject: ({ tokens, profile }) => {
      const claims = tokens.idToken ? decodeJwt(tokens.idToken) : null
      if (
        !claims ||
        typeof claims.sub !== 'string' ||
        claims.sub !== profile.sub ||
        claims.iss?.replace(/\/$/, '') !== oidc.issuer.replace(/\/$/, '')
      ) {
        throw new APIError('UNAUTHORIZED', { message: 'Invalid OIDC identity' })
      }
      return claims.sub
    },
  }
}

export async function pinOidcIssuer() {
  const oidc = loadOidcConfig()
  if (!oidc) return
  const issuer = oidc.issuer.replace(/\/$/, '')
  const url = new URL(issuer)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error('OIDC_ISSUER must be an HTTPS issuer URL (HTTP allowed on loopback)')
  const { authIssuer } = authSchema
  await db.insert(authIssuer).values({ providerId: 'oidc', issuer }).onConflictDoNothing()
  const [stored] = await db.select().from(authIssuer).where(eq(authIssuer.providerId, 'oidc'))
  if (stored?.issuer !== issuer)
    throw new Error('OIDC_ISSUER changed. Migrate existing provider identities before switching issuers.')
}

function connectedAccounts() {
  return {
    id: 'tondo-accounts',
    endpoints: {
      disconnectProvider: createAuthEndpoint(
        '/disconnect-provider',
        {
          method: 'POST',
          body: z.object({ provider: z.string(), accountId: z.string() }),
          use: [freshSessionMiddleware],
        },
        async (ctx) => {
          const { user } = ctx.context.session
          const { account } = authSchema
          const { provider, accountId } = ctx.body
          // A Whop subject owns billing, reservations and already-issued MCP grants.
          if (provider === 'credential' || (provider === 'whop' && env.TONDO_HOSTED))
            throw new APIError('FORBIDDEN', { message: 'This connection is required for your account.' })
          const login = loginProvidersConfig()
          const usable = new Set([
            ...(env.WHOP_CLIENT_ID ? ['whop'] : []),
            ...(login.enabled ? ['oidc'] : []),
            ...(['google', 'github', 'microsoft', 'apple'] as const).filter((key) => login[key]),
          ])
          await db.transaction(async (tx) => {
            // Serialize simultaneous disconnects for a user, including requests from other tabs.
            await tx
              .select({ id: authSchema.user.id })
              .from(authSchema.user)
              .where(eq(authSchema.user.id, user.id))
              .for('update')
            const rows = await tx.select().from(account).where(eq(account.userId, user.id))
            const target = rows.find((a) => a.providerId === provider && a.accountId === accountId)
            if (!target) throw new APIError('NOT_FOUND', { message: 'Connection not found.' })
            const hasOther = rows.some(
              (a) =>
                a.id !== target.id &&
                (a.providerId === 'credential'
                  ? env.AUTH_EMAIL_PASSWORD && a.password && (!REQUIRE_VERIFICATION || user.emailVerified)
                  : usable.has(a.providerId)),
            )
            if (!hasOther) throw new APIError('BAD_REQUEST', { message: 'Keep at least one sign-in method.' })
            await tx.delete(account).where(eq(account.id, target.id))
          })
          return ctx.json({ success: true })
        },
      ),
    },
  }
}

function buildAuth() {
  const oidc = loadOidcConfig()
  const google = loadGoogleConfig()
  const microsoft = loadMicrosoftConfig()
  const github = loadGithubConfig()
  const apple = loadAppleConfig()
  if (!env.AUTH_EMAIL_PASSWORD && !env.WHOP_CLIENT_ID && !oidc && !google && !microsoft && !github && !apple?.web)
    throw new Error('Configure a browser sign-in provider before disabling AUTH_EMAIL_PASSWORD')
  const ipAddressConfig = loadIpAddressConfig()
  /* BETTER_AUTH_SECRET and BETTER_AUTH_URL are required in production; a
     missing one fails at boot in server/env.ts */
  const prod = env.isProduction
  return betterAuth({
    appName: 'Tondo',
    /* the public origin — OAuth discovery/authorize/token URLs are built on
       it, so in dev it must be the web port that proxies /api and /mcp */
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    /* the provider tokens a social or SSO sign-in leaves on its account row,
       sealed with the auth secret; tondo never reads them back */
    // Better Auth requires the same email, verified on BOTH sides, for implicit links.
    // Different addresses can only be joined through the signed-in link-social flow.
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        requireLocalEmailVerified: true,
        disableImplicitLinking: !env.AUTH_AUTO_LINK_VERIFIED_EMAIL,
        allowDifferentEmails: true,
      },
    },
    disabledPaths: ['/unlink-account'],
    ...(ipAddressConfig && { advanced: { ipAddress: ipAddressConfig } }),
    /* prod: the public origin, plus any extras from env, plus Apple when its
       web flow is on: Apple returns the authorization code by POSTing a form
       from appleid.apple.com to /api/auth/callback/apple, and better-auth's
       CSRF check wants that origin trusted. dev: trust whichever origin the
       request came from (localhost, 127.0.0.1, LAN IP — all fine). */
    trustedOrigins: prod
      ? [env.BETTER_AUTH_URL, ...env.TRUSTED_ORIGINS, ...(apple?.web ? ['https://appleid.apple.com'] : [])]
      : (request) => {
          const origin = request?.headers.get('origin')
          return origin ? [origin] : []
        },
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
    socialProviders: {
      ...(google && {
        google: {
          clientId: google.clientId,
          clientSecret: google.clientSecret,
        },
      }),
      ...(microsoft && {
        microsoft: {
          clientId: microsoft.clientId,
          clientSecret: microsoft.clientSecret,
          tenantId: microsoft.tenantId,
        },
      }),
      /* GitHub's /user omits verification. Use the verified primary address from /user/emails. */
      ...(github && {
        github: {
          clientId: github.clientId,
          clientSecret: github.clientSecret,
          getUserInfo: async (token) => {
            if (!token.accessToken) return null
            const identity = await fetchGithubIdentity(token.accessToken)
            if (!identity) return null
            const { profile, id, ...user } = identity
            /* better-auth 1.7 keys the account by the raw profile's `id` (as a string, the
               account id every earlier sign-in stored), no longer by an id on `user`; the rest
               is GitHub's `/user` answer as it came */
            return { user, data: { ...profile, id } as unknown as GithubProfile }
          },
        },
      }),
      /* Apple: the Services ID pair drives the browser flow; the bundle id is
         the audience better-auth verifies native identity tokens against
         (POST /api/auth/sign-in/social { provider: 'apple', idToken }). A
         native-only setup has no Services ID, so the bundle id stands in as
         the client id (better-auth insists on one) and the secret stays
         empty — nothing but createAuthorizationURL reads it, and that path
         is unreachable without the web button. */
      ...(apple && {
        apple: {
          clientId: apple.web?.clientId ?? apple.appBundleIdentifier!,
          clientSecret: apple.web?.clientSecret ?? '',
          /* native tokens only make sense for a configured bundle id: without
             one, the id-token sign-in is off outright rather than verified
             against the Services ID (which Apple never puts in an app token) */
          disableIdTokenSignIn: !apple.appBundleIdentifier,
          ...(apple.appBundleIdentifier && {
            appBundleIdentifier: apple.appBundleIdentifier,
            verifyIdToken: appleIdentityTokenVerifier(apple.appBundleIdentifier),
          }),
        },
      }),
    },
    /* Verification is enforced only when an SMTP mailer is configured —
       without one (dev, tiny self-hosts) signup stays open and every email
       is printed to the server log instead, links included — and only when
       REQUIRE_EMAIL_VERIFICATION hasn't been turned off (see above). */
    emailAndPassword: {
      enabled: env.AUTH_EMAIL_PASSWORD,
      requireEmailVerification: REQUIRE_VERIFICATION,
      sendResetPassword: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          subject: 'Reset your Tondo password',
          text: `Hi ${user.name || 'there'},\n\nSomeone asked to reset the password for this Tondo account. If that was you, open this link (valid for 1 hour):\n\n${url}\n\nIf it wasn't you, ignore this email — nothing changes.`,
        })
      },
    },
    emailVerification: {
      sendOnSignUp: mailerConfigured,
      autoSignInAfterVerification: true,
      /* the moment ownership is proven is the moment ADMIN_EMAILS may act on
         it — without this, a listed admin would stay unprivileged until the
         next restart picked them up in syncAdmins */
      afterEmailVerification: async (user, request) => {
        // Whop organizations and seats are granted exclusively by membership checks.
        if (env.TONDO_HOSTED) return
        /* the same moment ends a change of sign-in email (server/emailChange.ts),
           which better-auth has already written: the old address hears of it
           first, whatever the role and invite work below does, and the new
           address, proven now, takes that role and those invites */
        const changed = await completedEmailChange(request)
        if (changed) announceEmailChange(user, changed.from)
        if (mayPromote({ email: user.email, emailVerified: true })) await promote(user.id, user.email)
        /* a verified address is the moment a workspace invite may be honoured */
        await acceptInvites(user.id, user.email)
        await joinDefaultWorkspace(user.id, defaultWorkspaceId())
      },
      sendVerificationEmail: async ({ user, url, token }) => {
        /* the new address's link of an email change, where `user` already
           carries that address */
        const change = await readEmailChange(token, env.BETTER_AUTH_SECRET)
        if (change) return sendMail(verificationMail(user, change, withLanding(url, 'done')))
        await sendMail({
          to: user.email,
          subject: 'Verify your Tondo email',
          text: `Hi ${user.name || 'there'},\n\nConfirm this email address to activate your Tondo account:\n\n${url}\n\nIf you didn't sign up for Tondo, ignore this email.`,
        })
      },
    },
    user: {
      /* the sign-in email of a verified account with a password: the current
         address approves, the new one verifies, guarded by emailChangeGuard
         below (server/emailChange.ts). Never updateEmailWithoutVerification. */
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
          await sendMail(confirmationMail(user, newEmail, withLanding(url, 'confirmed')))
        },
      },
      /* self-service account deletion (POST /api/auth/delete-user with the
         password; the iOS app needs it for App Store rule 5.1.1(v)). The user's
         own data goes first so nothing is left pointing at a vanished account. */
      deleteUser: {
        enabled: true,
        beforeDelete: async (user) => {
          /* canvas-actors: what the account can reach, read while it still can, for the
             delete hook below (a shared canvas it owns outlives it, and owners are not members) */
          deletingReach.set(
            user.id,
            (await canvasesFor(user.id)).map((canvas) => canvas.id),
          )
          await purgeUserData(user.id)
        },
      },
    },
    /* onboarding: every new user gets a canvas, and the demo agent performs
       on it the first time they arrive (see server/demo.ts) */
    databaseHooks: {
      user: {
        /* canvas-actors: actor sockets are checked only when they open, so a
           banned or deleted account's open ones are closed here */
        update: {
          after: async (user) => {
            if ((user as { banned?: boolean | null }).banned)
              await revokeUserActorAccess(
                user.id,
                (await canvasesFor(user.id)).map((canvas) => canvas.id),
              )
          },
        },
        delete: {
          after: async (user) => {
            await revokeUserActorAccess(user.id, deletingReach.get(user.id) ?? [])
            deletingReach.delete(user.id)
          },
        },
        create: {
          before: async (user) => {
            assertSignupDomainAllowed(user.email)
          },
          after: async (user) => {
            if (env.TONDO_HOSTED) return
            const canvasActors = await joinCanvasActors(user.id)
            const first = (user.name || 'Your').split(/\s+/)[0]
            /* the rest of sign-up goes on when its row could not be stored: they start with none */
            const canvas = await store
              .createStoredCanvas(`${first}'s first canvas`, user.id)
              .catch((error: unknown) => console.error(`[auth] no first canvas for ${user.id}`, error))
            if (canvas) demo.markPending(canvas.id)
            /* the other half of the ADMIN_EMAILS reconcile: syncAdmins covers
               people who already existed at boot, this covers signups after.
               With SMTP on, a fresh signup is never verified yet, so the
               promotion happens in afterEmailVerification instead. */
            if (mayPromote(user)) await promote(user.id, user.email)
            /* workspace invites are keyed by email: with a mailer they are
               honoured on verification (afterEmailVerification); without one
               nobody can verify, so only local development takes the
               address at face value — production refuses such invites up
               front (workspaces.unknownEmailInvitesAllowed), the line
               ADMIN_EMAILS draws too */
            if (!mailerConfigured && !env.isProduction) await acceptInvites(user.id, user.email)
            /* the default workspace is a membership like an invite, so it
               waits for a proven address the same way; a provider sign-up
               (SSO, Google) arrives verified and joins at once */
            if (!mailerConfigured || user.emailVerified) await joinDefaultWorkspace(user.id, defaultWorkspaceId())
            /* The webhook integrations import auth.ts while registering their routes. */
            const { extensions } = await import('./extensions.ts')
            const { id, name, email } = user
            for (const extension of extensions) {
              if (!extension.onAccountCreated) continue
              // A slow notification must not delay signup or the other extensions.
              void Promise.resolve()
                .then(() => extension.onAccountCreated?.({ id, name, email }, canvasActors))
                .catch((error: unknown) => console.error(`[auth] ${extension.id} account notification failed`, error))
            }
          },
        },
      },
    },
    /* OAuth provider for MCP clients: agents connect to /mcp with a bearer
       token their human approved in the browser (server/mcpOAuth.ts). */
    /* admin: role/ban/impersonate. 15 minutes rather than the default hour —
       an expired impersonation session doesn't revert to the admin, it signs
       them out entirely, so the window should be short and re-entered. */
    /* genericOAuth: SSO against an external OIDC provider, absent unless
       loadOidcConfig() finds a full config. As of better-auth 1.7.29,
       discoveryUrl is fetched when the auth context is first built (the
       first auth request, not boot) and again at sign-in if that failed, so
       an unreachable issuer surfaces at sign-in rather than at boot — an
       implementation detail of this version, not a documented contract, so
       don't rely on it.
       pkce: true because some IdPs reject a non-PKCE authorization code flow.
       redirectURI: better-auth 1.7 made a generic provider a social provider,
       whose callback is /api/auth/callback/oidc; identity providers have the
       1.6 one registered (/api/auth/oauth2/callback/oidc), so that is still
       the one sent, and server/mcpOAuth.ts routes what comes back to it.
    */
    plugins: [
      ...mcpOAuthPlugins(),
      connectedAccounts(),
      /* password, domain and signed-in checks around changing the sign-in email */
      emailChangeGuard({ allowedDomains: SIGNUP_EMAIL_DOMAINS }),
      admin({ impersonationSessionDuration: 15 * 60 }),
      /* oneTimeToken: how a Google / Microsoft / SSO sign-in finished in the
         system browser reaches the desktop app (src/lib/desktopAuth.ts). The
         browser session mints a token, the app redeems it and gets the same
         session's cookie. Single use, hashed at rest, two minutes to live —
         it travels through a tondo:// URL that lands in browser history. */
      oneTimeToken({ storeToken: 'hashed', expiresIn: 2 }),
      ...(env.WHOP_CLIENT_ID || oidc
        ? [
            genericOAuth({
              config: [
                ...(env.WHOP_CLIENT_ID ? [whopProvider(env.WHOP_CLIENT_ID)] : []),
                ...(oidc ? [oidcProvider(oidc)] : []),
              ],
            }),
          ]
        : []),
    ],
  })
}

export let auth: ReturnType<typeof buildAuth>

/** Must run after initDb() — the drizzle adapter captures the live db. */
export function initAuth() {
  auth = buildAuth()
}

/** The client's address as Better Auth's own rate limits read it (`AUTH_IP_HEADERS`,
 *  `AUTH_TRUSTED_PROXIES`), or null when no trustworthy one resolves. Never `req.ip`: behind
 *  Railway's edge that is the edge's address, shared by everyone, so a per-address limit keyed
 *  on it would let a few strangers lock everybody out. */
export function clientAddress(req: { headers: IncomingHttpHeaders }): string | null {
  return getIP(fromNodeHeaders(req.headers), auth.options)
}

/* userId -> display name, cached briefly: looked up on every authed MCP
   call, and a short TTL means account renames show up within a minute */
const userNames = new Map<string, { name: string; at: number }>()
const NAME_TTL_MS = 60_000

export async function getUserName(userId: string): Promise<string | undefined> {
  const cached = userNames.get(userId)
  if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.name
  const [row] = await db
    .select({ name: authSchema.user.name })
    .from(authSchema.user)
    .where(eq(authSchema.user.id, userId))
  if (row?.name) userNames.set(userId, { name: row.name, at: Date.now() })
  return row?.name
}

/* userId -> banned, same short cache: banning revokes browser sessions via
   better-auth, but MCP OAuth tokens stay valid until expiry — this check is
   what actually locks a banned user's agent out, so it runs per MCP call */
const banStates = new Map<string, { banned: boolean; at: number }>()

export async function isBanned(userId: string): Promise<boolean> {
  const cached = banStates.get(userId)
  if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.banned
  const [row] = await db
    .select({ banned: authSchema.user.banned })
    .from(authSchema.user)
    .where(eq(authSchema.user.id, userId))
  /* an unknown user is treated as banned: a token whose account is gone
     should not keep working */
  const banned = row ? !!row.banned : true
  banStates.set(userId, { banned, at: Date.now() })
  return banned
}

/** canvas-actors: a new account gets the flag while fewer than
 *  CANVAS_ACTORS_SIGNUP_CAP accounts have it. Never in the way of a signup:
 *  without actors configured, or when the write fails, the account is an
 *  ordinary one. */
async function joinCanvasActors(userId: string): Promise<boolean> {
  if (!env.DURABLE_ACTORS_CONTROL_PLANE_URL) return false
  try {
    return await featureFlags.enableWhileUnder(CANVAS_ACTORS, userId, env.CANVAS_ACTORS_SIGNUP_CAP)
  } catch (error) {
    console.error('[feature flags] signup enrolment failed', error)
    return false
  }
}
