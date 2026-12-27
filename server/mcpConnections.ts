import { env } from './env.ts'
import { nanoid } from 'nanoid'
import type { McpConnectionInfo } from '../shared/agentConnections.ts'
import { bindCredential, credentialOrganizations } from './tondo/membership.ts'
import { whopAccess, whopConnections } from './db/schema.ts'
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { db, type Db } from './db/index.ts'
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from './db/auth-schema.ts'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Older hosted tokens predate consent references and were bound to the browser session. */
export function oauthCredential(row: { referenceId: string | null; sessionId: string | null; clientId: string }) {
  const reference = row.referenceId ?? row.sessionId
  return reference ? `oauth:${reference}:${row.clientId}` : ''
}

/** The clients that can still reach this person's account: those holding an
 *  access or refresh token that has neither expired nor been retired. A client
 *  whose tokens all ran out has to sign in again anyway, so it is not listed;
 *  its newest access-token row stays in the table as `allowance.ts`'s proof
 *  that an agent once connected. */
export async function listMcpConnections(userId: string, now = new Date()): Promise<McpConnectionInfo[]> {
  const [access, refresh, consents, orgs] = await Promise.all([
    db
      .select({
        clientId: oauthAccessToken.clientId,
        scopes: oauthAccessToken.scopes,
        sessionId: oauthAccessToken.sessionId,
        referenceId: oauthAccessToken.referenceId,
        name: oauthClient.name,
        createdAt: oauthAccessToken.createdAt,
        lastUsedAt: oauthAccessToken.lastUsedAt,
        expiresAt: oauthAccessToken.expiresAt,
        revoked: oauthAccessToken.revoked,
      })
      .from(oauthAccessToken)
      .leftJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
      .where(eq(oauthAccessToken.userId, userId)),
    db
      .select({
        clientId: oauthRefreshToken.clientId,
        scopes: oauthRefreshToken.scopes,
        sessionId: oauthRefreshToken.sessionId,
        referenceId: oauthRefreshToken.referenceId,
        name: oauthClient.name,
        createdAt: oauthRefreshToken.createdAt,
        expiresAt: oauthRefreshToken.expiresAt,
        revoked: oauthRefreshToken.revoked,
      })
      .from(oauthRefreshToken)
      .leftJoin(oauthClient, eq(oauthClient.clientId, oauthRefreshToken.clientId))
      .where(eq(oauthRefreshToken.userId, userId)),
    db
      .select({ clientId: oauthConsent.clientId, createdAt: oauthConsent.createdAt })
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, userId)),
    credentialOrganizations(userId),
  ])

  const byClient = new Map<string, McpConnectionInfo>()
  const rows = [...access, ...refresh]
  for (const row of rows) {
    if (row.revoked || row.expiresAt <= now) continue
    const organization = orgs.get(oauthCredential(row)) ?? null
    const seen = byClient.get(row.clientId)
    if (!seen) {
      byClient.set(row.clientId, {
        clientId: row.clientId,
        name: row.name ?? 'Unknown client',
        connectedAt: row.createdAt.getTime(),
        lastUsedAt: null,
        scopes: [...new Set(row.scopes)],
        organization,
      })
      continue
    }
    seen.scopes = [...new Set([...seen.scopes, ...row.scopes])]
    // A legacy client with conflicting bindings has no single authorized organization.
    if (seen.organization?.id !== organization?.id) seen.organization = null
  }
  // Approval and use survive token rotation. Issuance is never evidence of use.
  for (const row of [...rows, ...consents]) {
    const seen = byClient.get(row.clientId)
    if (seen) seen.connectedAt = Math.min(seen.connectedAt, row.createdAt.getTime())
  }
  for (const row of access) {
    const seen = byClient.get(row.clientId)
    if (seen && row.lastUsedAt) seen.lastUsedAt = Math.max(seen.lastUsedAt ?? 0, row.lastUsedAt.getTime())
  }
  return [...byClient.values()].sort((a, b) => (b.lastUsedAt ?? b.connectedAt) - (a.lastUsedAt ?? a.connectedAt))
}

function clientBindings(userId: string, clientId: string) {
  return and(
    eq(whopConnections.userId, userId),
    sql`substring(${whopConnections.credential} from '^oauth:[^:]+:(.*)$') = ${clientId}`,
  )
}

type TokenTable = typeof oauthAccessToken | typeof oauthRefreshToken

function owned(table: TokenTable, userId: string, clientId: string) {
  return and(eq(table.userId, userId), eq(table.clientId, clientId))
}

/** Inspect only the requested client, including grants that can still refresh.
 * Serialize hosted changes across browser sessions of the same account. */
async function liveReferences(tx: Tx, userId: string, clientId: string, now: Date, workspaceId?: string) {
  if (env.TONDO_HOSTED) {
    // Match the payer/member lock order used during a team ownership transfer.
    await tx
      .select({ id: whopAccess.userId })
      .from(whopAccess)
      .where(or(eq(whopAccess.userId, userId), workspaceId ? eq(whopAccess.workspaceId, workspaceId) : undefined))
      .orderBy(whopAccess.userId)
      .for('update')
  }
  const references = (table: TokenTable) =>
    tx
      .select({ reference: sql<string | null>`coalesce(${table.referenceId}, ${table.sessionId})` })
      .from(table)
      .where(and(owned(table, userId, clientId), gt(table.expiresAt, now), isNull(table.revoked)))
  return references(oauthAccessToken).union(references(oauthRefreshToken))
}

/** Reserve a reference for this approval. A code still in flight after a disconnect
 * cannot acquire the binding of a later approval, even in the same browser. */
export async function bindMcpClient(userId: string, clientId: string, workspaceId: string) {
  return db.transaction(async (tx) => {
    const live = await liveReferences(tx, userId, clientId, new Date(), workspaceId)
    const bindings = clientBindings(userId, clientId)
    const previous = await tx.select().from(whopConnections).where(bindings)
    const matching = new Set(previous.filter((row) => row.workspaceId === workspaceId).map((row) => row.credential))
    if (live.some(({ reference }) => !reference || !matching.has(`oauth:${reference}:${clientId}`))) return null
    if (live[0]?.reference) return live[0].reference
    // No live tokens remain. A new approval must not reactivate old credentials.
    await tx.delete(whopConnections).where(bindings)
    const referenceId = nanoid()
    await bindCredential(tx, userId, `oauth:${referenceId}:${clientId}`, workspaceId)
    return referenceId
  })
}

/** Delete just this user's tokens, consent and hosted bindings for one client.
 * The next /mcp request checks the token row again. */
export async function disconnectMcpClient(userId: string, clientId: string, now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const live = await liveReferences(tx, userId, clientId, now)
    if (!live.length) return false
    await tx.delete(oauthAccessToken).where(owned(oauthAccessToken, userId, clientId))
    await tx.delete(oauthRefreshToken).where(owned(oauthRefreshToken, userId, clientId))
    if (env.TONDO_HOSTED) await tx.delete(whopConnections).where(clientBindings(userId, clientId))
    await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
    return true
  })
}

/* lastUsedAt is display metadata ("is this still in use?"): one design task
   is dozens of MCP calls, so a token row is touched at most once a minute,
   as agent keys are. `last_used_at` is Tondo's own column on the provider's
   access-token table; the provider neither reads nor writes it. */
const touched = new Map<string, number>()
const TOUCH_INTERVAL_MS = 60_000

/** Notes that the access-token row `tokenId` was just used at `/mcp`. */
export function touchMcpToken(tokenId: string, now = Date.now()) {
  if (now - (touched.get(tokenId) ?? 0) <= TOUCH_INTERVAL_MS) return
  touched.set(tokenId, now)
  if (touched.size > 10_000) touched.clear()
  db.update(oauthAccessToken)
    .set({ lastUsedAt: new Date(now) })
    .where(eq(oauthAccessToken.id, tokenId))
    .catch((err: unknown) => console.error('[mcp-connections] last-used write failed', err))
}
