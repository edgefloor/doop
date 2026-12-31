import type { ClientMessage, WireFrame } from '../../shared/types'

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
export function renderedFrame(frame: Pick<WireFrame, 'id' | 'updatedAt' | 'rendered'>, surface: HTMLElement | null) {
  const entry = pending.get(frame.id)
  if (!entry || !surface || entry.version !== frame.updatedAt || entry.rendered !== (frame.rendered ?? 0)) return
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (pending.get(frame.id) !== entry) return
      // A pinned WebKit document may be ready for measurements while a
      // preview still owns the screen. Let the visible surface acknowledge.
      if (!surface.isConnected || surface.closest('[hidden]') || surface.style.visibility === 'hidden') return
      pending.delete(frame.id)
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
    }),
  )
}
