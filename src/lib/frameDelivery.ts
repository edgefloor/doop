import type { ClientMessage, Presence, WireFrame } from '../../shared/types'

type Revision = Pick<WireFrame, 'id' | 'updatedAt' | 'rendered'>
const paintListeners = new Set<(frame: Revision) => void>()

export function onFramePaint(listener: (frame: Revision) => void) {
  paintListeners.add(listener)
  return () => paintListeners.delete(listener)
}

type Pending = {
  rendered: number
  version: number
  receipt: string
  received: number
  send: (message: ClientMessage) => void
}
const pending = new Map<string, Pending>()

export function trackFrameDelivery(frame: WireFrame, receipt: string, send: Pending['send']) {
  if (pending.size >= 128) pending.delete(pending.keys().next().value!)
  pending.set(frame.id, {
    rendered: frame.rendered ?? 0,
    version: frame.updatedAt,
    receipt,
    received: performance.now(),
    send,
  })
}

// Count a decoded preview or acknowledged document only after a paint opportunity.
// A superseding revision, hidden tab or parked frame cannot claim the receipt.
export function renderedFrame(frame: Revision, surface: HTMLElement | null) {
  const tracked = pending.get(frame.id)
  const entry =
    tracked && tracked.version === frame.updatedAt && tracked.rendered === (frame.rendered ?? 0) ? tracked : undefined
  if (!surface || (!entry && !paintListeners.size)) return
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // A pinned WebKit document may be ready for measurements while a
      // preview still owns the screen. Let the visible surface acknowledge.
      if (!surface.isConnected || surface.closest('[hidden]') || surface.style.visibility === 'hidden') return
      for (const notify of paintListeners) notify(frame)
      if (!entry || pending.get(frame.id) !== entry) return
      pending.delete(frame.id)
      acknowledge(entry, surface)
    }),
  )
}

// Drafts have no document revision. The exact preview object owns the
// receipt, so a newer image or a reconnect cannot claim an earlier paint.
type Preview = NonNullable<Presence['draftPreview']>
type Receipt = Pick<Pending, 'receipt' | 'received' | 'send'>
const drafts = new WeakMap<Preview, Receipt>()

export function trackDraftDelivery(preview: Preview, receipt: string, send: Receipt['send']) {
  drafts.set(preview, { receipt, received: performance.now(), send })
}

export function renderedDraft(preview: Preview, surface: HTMLElement, visible: () => boolean) {
  const entry = drafts.get(preview)
  if (!entry) return
  drafts.delete(preview)
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (surface.isConnected && visible()) acknowledge(entry, surface)
    }),
  )
}

function acknowledge(entry: Receipt, surface: HTMLElement) {
  const clientMs = Math.round(performance.now() - entry.received)
  if (clientMs > 60000 || document.visibilityState !== 'visible') return
  const box = surface.getBoundingClientRect()
  if (
    !box.width ||
    !box.height ||
    box.bottom <= 0 ||
    box.right <= 0 ||
    box.top >= innerHeight ||
    box.left >= innerWidth
  )
    return
  entry.send({ type: 'frame:rendered', receipt: entry.receipt, clientMs })
}
