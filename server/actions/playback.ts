import { healPartialHtml } from '../../shared/partialHtml.ts'
import { store } from '../store.ts'
import type { StreamRecord, StreamStore } from '../../shared/streamCommands.ts'
import type { Actor, Frame, StreamActor } from '../../shared/types.ts'
import { setKey, dropKey } from './effects.ts'

/** A stream as the server keeps it (shared/streamCommands.ts `StreamRecord`): the actor is
 *  who the room hears of. Replaced whole on every change, never edited in place. On an actor
 *  canvas it is a copy of the stream its actor keeps (the actor's row is the stream). */
export type StreamState = StreamRecord<Actor>

const streams = new Map<string, StreamState>() // frameId -> state

/** The server's streams, in memory, every change undone with the operation it was made in. */
export const memoryStreams: StreamStore<Actor> = {
  stream: (frameId) => streams.get(frameId),
  keepStream: (frameId, record) => setKey(streams, frameId, record),
  dropStream: (frameId) => dropKey(streams, frameId),
}

/** A frame's open stream as the server holds it, for a canvas actor's dry run of a stream
 *  command (shared/streamCommands.ts `StreamCommand.stream`). */
export function streamState(frameId: string): StreamRecord | undefined {
  return streams.get(frameId)
}

/** The streams open into a canvas's frames, for a canvas actor's dry run of any command whose
 *  outcome depends on them (server/actorDryRun.ts): by frame, each without its base, which
 *  only a stream's own chunks read. */
export function openStreams(canvasId: string): ({ frameId: string } & Omit<StreamRecord, 'base'>)[] {
  return [...streams]
    .filter(([frameId]) => store.getFrame(frameId)?.canvasId === canvasId)
    .map(([frameId, { base: _base, ...stream }]) => ({ frameId, ...stream }))
}

const STREAM_IDLE_MS = 30_000

export { healPartialHtml }

/** A metadata change during an append must still hide an incomplete script. */
export function frameForViewers(frame: Frame): Frame {
  return streams.has(frame.id) ? { ...frame, html: healPartialHtml(frame.html) } : frame
}

let idleTimer: NodeJS.Timeout | undefined

export function startIdleStreamChecks(): void {
  idleTimer ??= setInterval(() => settleIdle(Date.now()), 1000).unref()
}

/* What settles idle streams on each tick: the server's write entry installs it
   (`wireCanvasWrites`, server/canvasWrites.ts, called at boot), so that settling runs through
   the entry like every other write. Unwired, idle streams cannot settle, and that is said, once,
   rather than left quiet. */
let idleSettler: ((now: number) => void) | undefined
let unwiredSaid = false

function settleIdle(now: number) {
  if (idleSettler) return idleSettler(now)
  if (unwiredSaid || !idleStreams(now).length) return
  unwiredSaid = true
  console.error('[streams] idle streams cannot settle: wireCanvasWrites() was not called in this process')
}

/** Settle idle streams with `settle` on every tick. */
export function settleIdleStreamsWith(settle: (now: number) => void) {
  idleSettler = settle
}

/** One stream nobody has sent to for `STREAM_IDLE_MS`, as it stood when it was found idle. */
export type IdleStream = {
  frameId: string
  /** undefined for a frame that is gone, whose stream settling only closes */
  canvasId: string | undefined
  /** when it last received a chunk: it is settled only while that is still so */
  lastActivity: number
}

/** The streams nobody has sent to for `STREAM_IDLE_MS`: an agent that died mid-stream never
 *  sends the last chunk. The server settles each through the canvas write entry
 *  (`settleIdleStreams`, server/canvasWrites.ts). */
export function idleStreams(now = Date.now()): IdleStream[] {
  return [...streams]
    .filter(([, s]) => now - s.lastActivity > STREAM_IDLE_MS)
    .map(([frameId, s]) => ({ frameId, canvasId: store.getFrame(frameId)?.canvasId, lastActivity: s.lastActivity }))
}

export function isFrameStreaming(frameId: string): boolean {
  return streams.has(frameId)
}

export { isFrameStreaming as isFrameMidStream }

/** Only public badge fields belong on the wire. */
export function streamingActors(canvasId: string): Record<string, StreamActor> {
  const active = new Map<string, StreamActor>()
  for (const [id, { actor }] of streams) {
    if (store.getFrame(id)?.canvasId !== canvasId) continue
    const { name, color, agentKey } = actor
    active.set(id, { name, color, agentKey })
  }
  return Object.fromEntries(active)
}

export function isCanvasStreaming(canvasId: string): boolean {
  for (const id of streams.keys()) if (store.getFrame(id)?.canvasId === canvasId) return true
  return false
}
