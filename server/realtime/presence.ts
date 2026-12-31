import { recordTouch } from '../orbit/replay.ts'
import { isDeepStrictEqual } from 'node:util'
import type { AgentDraft } from '../actions/effects.ts'
import * as actions from '../actions.ts'
import {
  colorFor,
  type Actor,
  type AgentFocus,
  type Frame,
  type Presence,
  type ServerMessage,
} from '../../shared/types.ts'
import { agentKeyOf } from '../../shared/agentIdentity.ts'
import { carriesHtml, loadedHtmlLength } from '../frameHtml.ts'
import { connections } from './rooms.ts'
import { broadcast } from './broadcast.ts'

/** A changed profile photo reaches every room the person is in: their
 *  presence is re-announced with the new face (a join for a known clientId
 *  is an update on the client). */
export function refreshPresenceImage(userId: string, image: string | undefined): void {
  for (const conn of connections()) {
    if (conn.userId !== userId || conn.silent) continue
    conn.presence = { ...conn.presence, image }
    broadcast(conn.canvasId, { type: 'presence:join', presence: conn.presence }, conn.presence.clientId)
  }
}

// A burst has one pointer. Show the leading frame immediately and keep
// only the newest destination during the move. Writes still flash separately.
type Destination = { frameId: string | null; focus?: AgentFocus }
interface AgentState {
  presence: Presence
  lastSeen: number
  lastMove: number
  latest: Destination
  operation?: { id: string; timer: NodeJS.Timeout; previous?: string }
  drafting?: {
    item: symbol
    previous: Destination
    previousStatus: string
  }
  timer?: NodeJS.Timeout
}
const agentPresences = new Map<string, Map<string, AgentState>>()
const MOVE_MS = 240
// Cursor movement is immediate. Subsecond reads should never interrupt a
// sentence with a label that disappears before it can be read.
const OPERATION_LABEL_MS = 1000

function move(canvasId: string, state: AgentState) {
  const {
    presence,
    latest: { frameId, focus },
  } = state
  if (presence.activeFrameId === frameId && presence.focus === focus) return
  if (presence.activeFrameId !== frameId) state.lastMove = Date.now()
  presence.activeFrameId = frameId
  presence.focus = focus
  broadcast(canvasId, { type: 'editing', clientId: presence.clientId, frameId, focus })
}

function aim(canvasId: string, state: AgentState, destination: Destination) {
  state.latest = destination
  clearTimeout(state.timer)
  const { frameId } = destination
  const from = state.presence.activeFrameId
  const remaining = state.lastMove + MOVE_MS - Date.now()
  if (from && frameId && from !== frameId && remaining > 0) {
    state.timer = setTimeout(() => move(canvasId, state), remaining).unref()
  } else move(canvasId, state)
}

export function agentTouch(
  canvasId: string,
  agent: Pick<Actor, 'name' | 'owner' | 'brand' | 'agentKey'>,
  frameId?: string | null,
  status?: string | null,
  focus?: AgentFocus,
  draft?: AgentDraft,
) {
  const owner = agent.owner
  /* one presence per agent identity (shared/agentIdentity.ts), not per name:
     two agents both called "Claude" are two faces */
  const key = agentKeyOf(agent)
  if (draft && 'item' in draft && draft.helper) {
    if (!agentPresences.get(canvasId)?.get(key)?.presence.draftFrameIds?.length) return
  }
  const operation = draft && 'operation' in draft ? draft.operation : undefined
  if (!draft || 'reserve' in draft || operation)
    recordTouch(
      canvasId,
      key,
      frameId,
      status,
      focus,
      draft && 'reserve' in draft ? draft.reserve : undefined,
      operation,
    )
  let byKey = agentPresences.get(canvasId)
  if (draft && 'settled' in draft && byKey?.get(key)?.operation?.id !== draft.settled) return
  if (draft && 'release' in draft && byKey?.get(key)?.drafting?.item !== draft.release) return
  if (!byKey) agentPresences.set(canvasId, (byKey = new Map()))
  const destination = { frameId: frameId ?? null, focus }
  let state = byKey.get(key)
  const isNew = !state
  if (!state) {
    const presence: Presence = {
      clientId: `agent:${key}`,
      name: agent.name,
      color: colorFor(agent.name),
      kind: 'agent',
      owner,
      brand: agent.brand,
      ...(agent.agentKey ? { agentKey: agent.agentKey } : {}),
      activeFrameId: destination.frameId,
      focus,
    }
    state = { presence, latest: destination, lastSeen: Date.now(), lastMove: Date.now() }
    byKey.set(key, state)
  }
  const p = state.presence
  state.lastSeen = Date.now()
  if (owner && !p.owner) p.owner = owner
  /* a presence first seen through a task update has no client to read; the
     next tool call brings one, and viewers get the presence again */
  const learnedBrand = !isNew && !!agent.brand && p.brand !== agent.brand
  if (learnedBrand) p.brand = agent.brand
  const before = p.loadingFrame
  const upcoming = p.upcomingFrames
  // An operation temporarily covers the last deliberate update. End only
  // the operation that owns the label, even when parallel reads overlap.
  const settling = draft && 'settled' in draft
  const previous = state.operation ? state.operation.previous : p.status
  if (state.operation && (settling || status !== undefined || (draft && ('release' in draft || 'item' in draft)))) {
    clearTimeout(state.operation.timer)
    delete state.operation
  }
  if (settling) status = previous ?? ''
  if (operation && status) {
    const label = status
    const restore = frameId !== undefined && state.drafting ? state.drafting.previousStatus : previous
    const timer = setTimeout(() => {
      if (state.operation?.timer !== timer) return
      p.status = label
      broadcast(canvasId, { type: 'status', clientId: p.clientId, status: label })
    }, OPERATION_LABEL_MS).unref()
    state.operation = { id: operation, timer, previous: restore }
    status = restore ?? ''
  }
  if (state.drafting && !operation && !settling && !(draft && 'item' in draft)) {
    // When a draft is abandoned, restore only the temporary label.
    // A real operation or a user-visible status update takes precedence.
    if (draft && 'release' in draft) status = state.drafting.previousStatus
    else if (status !== undefined) state.drafting.previousStatus = status ?? ''
  }
  if (draft && 'item' in draft) {
    const destinationBeforeDraft = state.drafting?.previous ?? state.latest
    if (state.drafting?.item !== draft.item)
      state.drafting = {
        item: draft.item,
        previous: destinationBeforeDraft,
        previousStatus: state.drafting?.previousStatus ?? previous ?? '',
      }
    if (draft.frameId) aim(canvasId, state, { frameId: draft.frameId })
    else aim(canvasId, state, destinationBeforeDraft)
    const id = draft.helper ? p.draftFrameIds?.[0] : draft.frameId
    // Keep the agent's narration in chat. The inferred activity belongs on
    // the waiting screen only, and must never create a new destination.
    if (draft.helper) status = state.drafting.previousStatus
    const label = draft.helper ?? status
    const loading = id && p.draftFrameIds?.includes(id) && label ? { frameId: id, label } : undefined
    if (!isDeepStrictEqual(loading, before)) p.loadingFrame = loading
    if (!isDeepStrictEqual(upcoming, draft.upcoming)) p.upcomingFrames = draft.upcoming
  } else if (frameId !== undefined || status === null || (draft && 'release' in draft)) {
    if (frameId !== undefined) {
      if (!isNew) aim(canvasId, state, destination)
    } else if (state.drafting) aim(canvasId, state, state.drafting.previous)
    // Real actions take the pointer immediately. The rest of the batch
    // stays visible until each create commits, or this input is disposed.
    if (upcoming && state.drafting && frameId !== undefined && status !== null && !(draft && 'release' in draft)) {
      state.drafting.previous = destination
    } else {
      delete state.drafting
      delete p.upcomingFrames
    }
    delete p.loadingFrame
  }
  let statusChanged = false
  if (status !== undefined) {
    const next = status?.trim() || undefined
    if (p.status !== next) {
      p.status = next
      statusChanged = true
    }
  }
  const draftFrameId = draft && 'reserve' in draft ? draft.reserve : undefined
  const reserved = draftFrameId && !p.draftFrameIds?.includes(draftFrameId)
  if (reserved) p.draftFrameIds = [...(p.draftFrameIds ?? []), draftFrameId]
  const finished = status === null && !!p.draftFrameIds
  if (finished) delete p.draftFrameIds
  if (isNew || learnedBrand || reserved || finished || before !== p.loadingFrame || upcoming !== p.upcomingFrames) {
    broadcast(canvasId, { type: 'presence:join', presence: p })
  } else if (statusChanged) {
    broadcast(canvasId, { type: 'status', clientId: p.clientId, status: p.status ?? null })
  }
  if (focus?.kind !== 'read' || !frameId) return
  const current = state
  return (point: { x: number; y: number }) => {
    // Even another inspection of the same revision supersedes this one.
    if (current.latest !== destination || byKey.get(key) !== current) return
    destination.focus = { ...focus, point }
    if (p.activeFrameId === frameId) move(canvasId, current)
  }
}

// Committed room writes are common to MCP, Orbit and human collaborators.
// Announce a reservation before its frame so clients never boot a blank
// document. Release it after the first content so they can hand off to paint.
export function broadcastAction(canvasId: string, message: ServerMessage, exclude?: string) {
  broadcast(canvasId, message, exclude)
  // The actual frame message must precede removal of its predicted box.
  // A phone can paint between any two messages, even in a single transaction.
  if (message.type === 'frame:created' && message.actor.kind === 'agent') {
    const p = agentPresences.get(canvasId)?.get(agentKeyOf(message.actor))?.presence
    const boxes = p?.upcomingFrames
    if (!p || !boxes) return
    const { pageId, x, y } = message.frame
    const samePage = (b: (typeof boxes)[number]) => !pageId || b.pageId === pageId
    let i = boxes.findIndex((b) => samePage(b) && b.x === x && b.y === y)
    if (i < 0) i = boxes.findIndex(samePage)
    if (i < 0) return
    const remaining = boxes.filter((_, n) => n !== i)
    if (!remaining.length) delete p.upcomingFrames
    else {
      if (!i && !p.draftFrameIds?.length) remaining[0] = { ...remaining[0]!, label: boxes[0]!.label }
      p.upcomingFrames = remaining
    }
    broadcast(canvasId, { type: 'presence:join', presence: p })
    return
  }
  const released =
    message.type === 'frame:deleted'
      ? message.frameId
      : message.type === 'frame:updated' && carriesHtml(message.frame)
        ? message.frame.id
        : undefined
  if (!released) return
  for (const { presence } of agentPresences.get(canvasId)?.values() ?? []) {
    if (!presence.draftFrameIds?.includes(released)) continue
    if (message.type === 'frame:updated' && !loadedHtmlLength(message.frame as Frame)) continue
    if (presence.loadingFrame?.frameId === released) delete presence.loadingFrame
    presence.draftFrameIds = presence.draftFrameIds.filter((id) => id !== released)
    if (!presence.draftFrameIds.length) delete presence.draftFrameIds
    broadcast(canvasId, { type: 'presence:join', presence })
  }
}

export function agentsInRoom(canvasId: string): Presence[] {
  return Array.from(agentPresences.get(canvasId)?.values() ?? [], (state) => state.presence)
}

export function hasAgentPresence(canvasId: string): boolean {
  return (agentPresences.get(canvasId)?.size ?? 0) > 0
}

export function startPresenceExpiry(): void {
  setInterval(() => expireAgentPresence(Date.now()), 5000)
}

/** Ends the presence of every agent that has not been heard from for long enough at `now`. */
export function expireAgentPresence(now: number): void {
  for (const [canvasId, byKey] of agentPresences) {
    for (const [key, { presence: p, lastSeen, timer, operation }] of byKey) {
      /* an agent with a posted status is likely thinking between tool calls —
         keep it (and its status) on screen longer before expiring */
      if (now - lastSeen > (p.status ? 60_000 : 20_000)) {
        clearTimeout(timer)
        clearTimeout(operation?.timer)
        byKey.delete(key)
        broadcast(canvasId, { type: 'presence:leave', clientId: p.clientId })
        void actions.endAgentTasks(canvasId, p, lastSeen)
      }
    }
  }
}
