import { canvasPages, COMPONENTS_PAGE, framePageId } from '../../shared/pages'
import type { ClientCanvas, Frame } from '../../shared/types'
import { useStore } from './store'

type FlightCanvas = Pick<ClientCanvas, 'id' | 'pages' | 'frames' | 'components'>

/** A component's main is a building block the agent files away, not what the
 *  person asked for: one made from markup lands on the Components page, and
 *  the frame can arrive before the component naming it does. */
function isComponentMain(canvas: FlightCanvas, frame: Frame): boolean {
  if (canvas.components?.some((def) => def.mainFrameId === frame.id)) return true
  const pageId = framePageId(canvas, frame)
  return canvasPages(canvas).find((page) => page.id === pageId)?.name === COMPONENTS_PAGE
}

/** The first frame not in `known` that a composer submit should fly to, or
 *  undefined while none has arrived. Component mains are passed over, so the
 *  person stays on their page until the deliverable itself shows up. */
export function arrivedDeliverable(
  canvas: FlightCanvas,
  known: ReadonlySet<string>,
  delivered?: readonly string[],
): Frame | undefined {
  return canvas.frames.find(
    (frame) => !known.has(frame.id) && (!delivered || delivered.includes(frame.id)) && !isComponentMain(canvas, frame),
  )
}

let cancelPendingFlight: (() => void) | undefined

/** Home queues a card before the room opens. The in-canvas composer may
 * close before it finishes. In either case the card and its first design
 * can arrive in either order, and another person's work must not take focus. */
export function flyToNextFrame(canvasId: string, taskId: string, knownIds: string[]) {
  cancelPendingFlight?.()
  const known = new Set(knownIds)
  const unsubscribe = useStore.subscribe((s, previous) => {
    if (!s.canvas) return
    if (s.canvas.id !== canvasId || s.openCommentThreadId || s.following) return stop()
    if (
      previous.canvas?.id === canvasId &&
      (s.flyTo !== previous.flyTo || (previous.activePageId && previous.activePageId !== s.activePageId))
    )
      return stop()
    if (s.canvas.frames === previous.canvas?.frames && previous.tasks === s.tasks) return
    check()
  })
  // A slow task must not move the camera after someone starts using the stage.
  function takeControl(event: Event) {
    if (event.target instanceof Element && event.target.closest('.stage')) stop()
  }
  window.addEventListener('pointerdown', takeControl, true)
  window.addEventListener('wheel', takeControl, { capture: true, passive: true })
  // Backstop for a tab that never joins its room or misses the task ending.
  const timer = window.setTimeout(stop, 30 * 60_000)
  function stop() {
    unsubscribe()
    window.removeEventListener('pointerdown', takeControl, true)
    window.removeEventListener('wheel', takeControl, true)
    window.clearTimeout(timer)
    if (cancelPendingFlight === stop) cancelPendingFlight = undefined
  }
  function check() {
    const s = useStore.getState()
    if (s.canvas?.id !== canvasId) return
    const task = s.tasks.find((t) => t.id === taskId)
    if (task?.endedAt || task?.failedAt || s.following || s.openCommentThreadId) return stop()
    if (!task?.frameIds?.length) return
    const frame = arrivedDeliverable(s.canvas, known, task.frameIds)
    if (!frame) return
    stop()
    s.requestFlyTo(frame.id)
  }
  cancelPendingFlight = stop
  check()
}
