import type { ClientMessage, WireFrame } from '../../shared/types'

type Revision = Pick<WireFrame, 'id' | 'updatedAt' | 'rendered'>
// A create can arrive fully populated, with no preceding reservation. Notify
// the stage before the store update so it can cover the first document paint.
type FrameCreated = (frame: WireFrame) => void
const createListeners = new Set<FrameCreated>()

export function onAgentFrameCreated(listener: FrameCreated) {
  createListeners.add(listener)
  return () => {
    createListeners.delete(listener)
  }
}

export function agentFrameCreated(frame: WireFrame) {
  for (const notify of createListeners) notify(frame)
}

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
