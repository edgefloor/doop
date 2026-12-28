import type { Frame } from '../../shared/types'
import { beginMutation } from './editorMutation'
import { commitFrameGesture } from './frameMutations'
import { isStackLocked, isStandalonePick } from './layerEdits'
import { NUDGE_PAUSE_MS } from './nudgeTiming'
import { currentPageCanvas } from './pages'
import { canEditOpenCanvas, pickedSelectors, useStore } from './store'

type Position = Pick<Frame, 'x' | 'y'>
type Move = { frameId: string; before: Position; after: Position }

function at(frame: Frame, position: Position) {
  return frame.x === position.x && frame.y === position.y
}

function save(moves: Move[]) {
  const s = useStore.getState()
  const frames = new Map(s.canvas?.frames.map((frame) => [frame.id, frame]))
  const restore: Record<string, Position> = {}
  const changes = moves.filter(({ frameId, before, after }) => {
    const frame = frames.get(frameId)
    // Skip a round trip, or a frame a peer moved or removed during the preview.
    if (!frame || !at(frame, after) || at(frame, before)) return false
    if (canEditOpenCanvas(s) && !isStackLocked(frame)) return true
    restore[frameId] = before
    return false
  })
  if (Object.keys(restore).length) s.patchFramesLocal(restore)
  commitFrameGesture(changes, true)
}

/** Like a drag, preview every step in the store and save the final positions
 *  together. A different selection or another command ends the adjustment. */
export function frameNudges() {
  let moves: Move[] = []
  let timer: number | undefined
  let finish: (() => void) | undefined

  function flush() {
    window.clearTimeout(timer)
    finish?.()
    finish = undefined
    moves = []
  }

  function start() {
    const mutation = beginMutation()
    // Undo from outside the keyboard (e.g. a native menu) also waits for
    // the preview, then for every save the flush starts.
    void mutation.track(
      new Promise<void>((resolve) => {
        finish = () => {
          resolve()
          if (mutation.current()) save(moves)
        }
      }),
    )
  }

  function move(dx: number, dy: number) {
    const s = useStore.getState()
    if (!canEditOpenCanvas(s)) return false
    const frames = currentPageCanvas()?.frames ?? []
    const picked = s.selectedElement
    const ids = new Set(picked ? [picked.frameId] : s.selectedIds)
    const targets = frames.filter((frame) => ids.has(frame.id) && !isStackLocked(frame))
    if (!targets.length || (picked && !isStandalonePick(targets[0]!, pickedSelectors(s)))) return false
    if (
      targets.length !== moves.length ||
      targets.some((f, i) => f.id !== moves[i]!.frameId || !at(f, moves[i]!.after))
    ) {
      flush()
      start()
    }
    moves = targets.map(({ id, x, y }, i) => ({
      frameId: id,
      before: moves[i]?.before ?? { x, y },
      after: { x: x + dx, y: y + dy },
    }))
    s.patchFramesLocal(Object.fromEntries(moves.map(({ frameId, after }) => [frameId, after])))
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, NUDGE_PAUSE_MS)
    return true
  }

  return { move, flush }
}
