import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '../env.ts'
import { mapTondoAssets } from '../../shared/tondoAssets.ts'

// A frame lives on an opaque sandbox origin and cannot rely on its parent's cookies.
// Bind each temporary capability to one file and its actual owning canvas.
const tag = (body: string) =>
  createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update('tondo:asset:v1:' + body)
    .digest()
export function assetTicket(id: string, canvasId: string, userId: string | null, now = Date.now()) {
  const body = Buffer.from(JSON.stringify([id, canvasId, userId, now + 180000])).toString('base64url')
  return body + '.' + tag(body).toString('base64url')
}
export function ticketOwner(
  ticket: unknown,
  id: string,
  canvasId: string | null,
  now = Date.now(),
): string | null | undefined {
  if (!canvasId || typeof ticket !== 'string' || ticket.length > 1024) return
  const [body, sig, extra] = ticket.split('.')
  if (!body || !sig || extra !== undefined) return
  const provided = Buffer.from(sig, 'base64url')
  if (provided.length !== 32 || !timingSafeEqual(tag(body), provided)) return
  const [file, canvas, user, expiry] = JSON.parse(Buffer.from(body, 'base64url').toString())
  if (file === id && canvas === canvasId && expiry > now) return user
}
export function rendererAssets(html: string, canvasId: string) {
  return mapTondoAssets(html, env.BETTER_AUTH_URL, (id, path) => path + '?td_asset=' + assetTicket(id, canvasId, null))
}
