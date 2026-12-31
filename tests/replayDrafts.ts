import { vi } from 'vitest'
import type { Actor, AgentFocus, Canvas, Frame, ServerMessage } from '../shared/types.ts'
import type { ToolInputObserver } from '../packages/orbit/index.ts'
import type { FramePlacement } from '../server/resident/runState.ts'
import { draftProgress } from '../server/resident/progress.ts'
import { agentTouch, wire, openRooms } from '../server/actions/effects.ts'
import { store } from '../server/store.ts'
import { agentTouch as touch, broadcastAction } from '../server/realtime/presence.ts'
import * as room from '../server/realtime/broadcast.ts'

export type Start = {
  version: number
  started: number
  userId: string
  actor: Actor
  placement?: FramePlacement
  cold: string[]
  init: Extract<ServerMessage, { type: 'init' }>
}
export type Update = { t: number; data: ServerMessage }
type Event = { t: number } & (
  | { kind: 'input'; data: { id: number; tool: string; turn: number } }
  | { kind: 'delta'; data: { id: number; delta: string } }
  | { kind: 'complete'; data: { id: number; input: string } }
  | { kind: 'dispose'; data: { id: number } }
  | { kind: 'execute'; data: { id: string; tool: string } }
  | { kind: 'settled'; data: { id: string } }
  | {
      kind: 'touch'
      data: {
        frameId?: string | null
        status?: string | null
        focus?: AgentFocus
        reserve?: string
        operation?: string
      }
    }
  | { kind: 'room'; data: ServerMessage }
  | { kind: 'end' }
)

// No model, VM, database or tool execution. Run the current server's draft
// observer and presence lifecycle against recorded deltas and committed writes.
export function regenerate(start: Start, events: Event[]) {
  const { actor, started, placement } = start
  const canvas = structuredClone(start.init.canvas) as Canvas
  const { id } = canvas
  const messages: Update[] = []
  // Earlier recordings captured operation labels between dispatch and
  // settlement, before the touch itself carried the operation ID.
  const legacy = !events.some((e) => e.kind === 'touch' && e.data.operation)
  const running = new Set<string>()
  const inputs = new Map<number, ToolInputObserver>()
  const byId = (frameId: string) => canvas.frames.find((f) => f.id === frameId)
  const drafts = draftProgress(id, actor, () => false, undefined, placement)
  const oldTouch = agentTouch
  const rooms = openRooms
  vi.useFakeTimers({ now: started, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const getCanvas = vi.spyOn(store, 'getCanvas').mockImplementation(() => canvas)
  const getFrame = vi.spyOn(store, 'getFrame').mockImplementation(byId)
  const send = vi.spyOn(room, 'broadcast').mockImplementation((_, data) => {
    messages.push({ t: Date.now() - started, data: structuredClone(data) })
  })
  wire(broadcastAction, touch)
  try {
    for (const e of events) {
      vi.advanceTimersByTime(Math.max(0, started + e.t - Date.now()))
      switch (e.kind) {
        case 'input': {
          const observer = drafts.observe(e.data.tool, e.data.turn)
          if (observer) inputs.set(e.data.id, observer)
          break
        }
        case 'delta':
          inputs.get(e.data.id)?.push(e.data.delta)
          break
        case 'complete':
          inputs.get(e.data.id)?.complete?.(e.data.input)
          break
        case 'dispose':
          inputs.get(e.data.id)?.dispose()
          inputs.delete(e.data.id)
          break
        case 'execute':
          if (e.data.tool !== 'set_status') running.add(e.data.id)
          break
        case 'settled':
          if (running.delete(e.data.id)) agentTouch(id, actor, undefined, undefined, undefined, { settled: e.data.id })
          break
        case 'touch': {
          const { frameId, status, focus, reserve } = e.data
          const operation = e.data.operation ?? (legacy && status && running.size === 1 ? [...running][0] : undefined)
          agentTouch(id, actor, frameId, status, focus, reserve ? { reserve } : operation ? { operation } : undefined)
          break
        }
        case 'room': {
          const msg = e.data
          if (['presence:join', 'status', 'editing', 'presence:leave'].includes(msg.type)) break
          if (msg.type === 'frame:created' || msg.type === 'frame:updated') {
            const frame = byId(msg.frame.id)
            if (frame) Object.assign(frame, msg.frame)
            else canvas.frames.push({ html: '', ...msg.frame } as Frame)
          }
          if (msg.type === 'frame:deleted') canvas.frames = canvas.frames.filter((f) => f.id !== msg.frameId)
          if (msg.type === 'canvas:pages') canvas.pages = msg.pages
          broadcastAction(id, msg)
          break
        }
      }
    }
    return messages
  } finally {
    send.mockRestore()
    getFrame.mockRestore()
    getCanvas.mockRestore()
    wire(() => {}, oldTouch, rooms)
    vi.useRealTimers()
  }
}
