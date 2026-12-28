import { frameWorldPoint, rotatedBounds } from '../../shared/frameRotation'
import type { Frame } from '../../shared/types'
import { frameShows, measureElement, requestFrame } from './frameBridge'
import type { WorldBox } from './viewFit'

/** One trip to the live document, even for a multi-pick. A frame's CSS rotation is outside that document. */
export async function selectionBounds(frame: Frame, selectors: string[]): Promise<WorldBox | null> {
  const primary = selectors.at(-1)
  if (!primary || frame.hidden || !(await frameShows(frame.id, frame.html))) return null
  const rects =
    selectors.length === 1
      ? [(await requestFrame(frame.id, 'tondo:locate', { selector: primary }))?.rect]
      : (await measureElement(frame.id, primary, { x: 0, y: 0 }, selectors))?.rects
  if (!rects || rects.length !== selectors.length) return null
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const rect of rects) {
    if (!rect || (!rect.width && !rect.height)) return null
    const centre = frameWorldPoint({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, frame)
    const { width, height } = rotatedBounds(rect, frame.rotation ?? 0)
    left = Math.min(left, centre.x - width / 2)
    top = Math.min(top, centre.y - height / 2)
    right = Math.max(right, centre.x + width / 2)
    bottom = Math.max(bottom, centre.y + height / 2)
  }
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}
