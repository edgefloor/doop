import { htmlTokens } from '../../shared/htmlTokens.ts'
import { headSlots } from '../../shared/htmlSlots.ts'
import { sharedEnd, sharedStart } from '../../shared/commonEnds.ts'
import { healPartialHtml } from '../../shared/partialHtml.ts'
import { afterCommit, inTransaction } from '../journal.ts'
import { store } from '../store.ts'
import { htmlLoaded } from '../frameHtml.ts'
import type { StreamRecord, StreamStore } from '../../shared/streamCommands.ts'
import type { Actor, Frame, StreamActor } from '../../shared/types.ts'
import { broadcast, edit, setKey, dropKey } from './effects.ts'
import { endAutoTask } from './tasks.ts'

/* ------------------------------------------------------------------ */
/* Live rendering of agent writes.                                     */
/*                                                                     */
/* Streams (append_frame_html): every chunk broadcasts the moment it   */
/* arrives — viewers track the agent's real progress with no artificial*/
/* pacing. Stream state only carries the "designing…" badge, the       */
/* escape latch, and a timeout for agents that never send done=true.   */
/*                                                                     */
/* One-shot writes (set_frame_html, agent create_frame with html) play */
/* back at body boundaries. Styles arrive with the first content and   */
/* one long tag never consumes most of the playback time.               */
/* ------------------------------------------------------------------ */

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

interface RevealState {
  /** started by an operation that has not committed yet: viewers have not heard of this
   *  write, so the playback does not tick until they have */
  held?: boolean
  actor: Actor
  /** how many chars of the frame's html are currently revealed to viewers */
  shown: number
  steps: number[]
  started: number
}

const reveals = new Map<string, RevealState>() // frameId -> state

const TICK_MS = 80
const MAX_REVEAL_STEPS = 30
const STREAM_IDLE_MS = 30_000

/** Whole text runs and visual elements. Skip the invisible head and coalesce
 * nearby stops so even a large page costs at most 30 broadcasts. */
export function revealSteps(html: string, shown: number): number[] {
  const start = Math.max(shown, headSlots(html).end)
  const gap = Math.ceil((html.length - start) / MAX_REVEAL_STEPS)
  const steps: number[] = []
  for (const token of htmlTokens(html)) {
    if (token.end <= start || token.end >= html.length - gap) continue
    if (token.end - (steps.at(-1) ?? -Infinity) < gap) continue
    if (token.kind === 'text' && !token.raw && html.slice(token.start, token.end).trim()) steps.push(token.end)
    else if (
      token.kind === 'tag' &&
      (token.closing
        ? ['svg', 'tondo-use', 'section', 'div'].includes(token.name)
        : ['img', 'video', 'canvas', 'input', 'hr'].includes(token.name))
    )
      steps.push(token.end)
  }
  steps.push(html.length)
  return steps
}

export { healPartialHtml }

/** What viewers have of a frame mid-playback: the first `shown` chars, healed to paint. */
function revealedHtml(frame: Frame, shown: number): string {
  return shown >= frame.html.length ? frame.html : healPartialHtml(frame.html.slice(0, shown))
}

/** The frame as viewers have it, for a broadcast that does not change its design (a
 *  rename, resize, restack or sign-off): mid-playback the part revealed so far, or the
 *  finished design would flash in before the playback goes on from where it was; mid-stream
 *  what arrived, healed like every chunk, so a script cut off mid-way never runs. */
export function frameForViewers(frame: Frame): Frame {
  const playing = reveals.get(frame.id)
  if (playing) return { ...frame, html: revealedHtml(frame, playing.shown) }
  return streams.has(frame.id) ? { ...frame, html: healPartialHtml(frame.html) } : frame
}

/** Where two documents diverge, and how much they share at the start plus
 *  the end. An edit in one spot (a find/replace, typing in one element)
 *  leaves nearly everything shared however early in the document it sits;
 *  only a rewrite scores low. */
export function sharedSpan(a: string, b: string): { prefix: number; shared: number } {
  const prefix = sharedStart(a, b)
  const suffix = sharedEnd(a, b, Math.min(a.length, b.length) - prefix)
  return { prefix, shared: prefix + suffix }
}

export function startReveal(frame: Frame, actor: Actor, shown: number) {
  const reveal: RevealState = {
    held: inTransaction(),
    actor,
    shown,
    steps: revealSteps(frame.html, shown),
    started: Date.now(),
  }
  setKey(reveals, frame.id, reveal)
  afterCommit(() => {
    reveal.started = Date.now()
    reveal.held = false
  })
  broadcast(frame.canvasId, { type: 'frame:streaming', frameId: frame.id, active: true, actor })
}

export function finishReveal(frameId: string) {
  const r = reveals.get(frameId)
  if (!r) return
  dropKey(reveals, frameId)
  const frame = store.getFrame(frameId)
  if (!frame) return
  broadcast(frame.canvasId, { type: 'frame:streaming', frameId, active: false, actor: r.actor })
  endAutoTask(frame.canvasId, r.actor)
}

let playbackTimer: NodeJS.Timeout | undefined

/** Start reveals and idle stream checks once the server has wired its write entry. */
export function startFramePlayback(): void {
  playbackTimer ??= setInterval(tickFrames, TICK_MS).unref()
}

function tickFrames() {
  const now = Date.now()
  for (const [frameId, r] of reveals) {
    if (r.held) continue
    const frame = store.getFrame(frameId)
    if (!frame) {
      reveals.delete(frameId)
      continue
    }
    /* its page left memory mid-playback: whoever reads it next gets it whole */
    if (!htmlLoaded(frame)) {
      finishReveal(frameId)
      continue
    }
    // Give each change a beat, skipping ahead if the event loop was busy.
    const interval = Math.min(280, 2400 / r.steps.length)
    const next = r.steps[Math.floor((now - r.started) / interval)] ?? frame.html.length
    if (next === r.shown && next < frame.html.length) continue
    r.shown = next
    if (r.shown >= frame.html.length) {
      broadcast(frame.canvasId, { type: 'frame:updated', frame, actor: r.actor })
      finishReveal(frameId)
      continue
    }
    broadcast(frame.canvasId, {
      type: 'frame:updated',
      frame: { ...frame, html: revealedHtml(frame, r.shown) },
      actor: r.actor,
    })
  }
  settleIdle(now)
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

/** An agent is appending to this frame right now. A one-shot reveal does not count: it is
 *  only playback of what is already stored, so background work may rewrite the frame. */
export function isFrameMidStream(frameId: string): boolean {
  return streams.has(frameId)
}

export function isFrameStreaming(frameId: string): boolean {
  return streams.has(frameId) || reveals.has(frameId)
}

/** A join can miss either edge of a stream. Only the badge fields belong on the wire,
 *  never the stream's base document or the actor's account details. */
export function streamingActors(canvasId: string): Record<string, StreamActor> {
  const active = new Map<string, StreamActor>()
  for (const group of [streams, reveals]) {
    for (const [id, { actor }] of group) {
      if (store.getFrame(id)?.canvasId !== canvasId) continue
      const { name, color, agentKey } = actor
      active.set(id, { name, color, agentKey })
    }
  }
  return Object.fromEntries(active)
}

/** Whether any frame on the canvas has a stream or playback open, which
 *  keeps the canvas's frame HTML in memory (store.evictIdle). */
export function isCanvasStreaming(canvasId: string): boolean {
  for (const frameId of [...streams.keys(), ...reveals.keys()]) {
    if (store.getFrame(frameId)?.canvasId === canvasId) return true
  }
  return false
}

/** Keep an active reveal in sync when a frame edit or token rename changes its source. */
export function rewindReveal(frame: Frame, prefix: () => number, actor?: Actor): boolean {
  const open = reveals.get(frame.id)
  if (!open) return false
  edit(open)
  if (actor) open.actor = actor
  open.shown = Math.min(open.shown, prefix())
  open.steps = revealSteps(frame.html, open.shown)
  open.started = Date.now()
  return true
}
