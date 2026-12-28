import { isCanvasElementHtml } from '../../shared/canvasPreview'
import { framePageId } from '../../shared/pages'
import type { State } from './store'

/** Comparison is local to this page. Keep each slot even if a peer hides,
 *  moves or deletes its frame, without showing a stale copy in its place. */
export function comparisonFrame(s: State, id: string) {
  const { canvas, activePageId } = s
  const frame = canvas?.frames.find((item) => item.id === id)
  if (!canvas || !frame || frame.hidden || framePageId(canvas, frame) !== activePageId) return
  return isCanvasElementHtml(frame.html) ? undefined : frame
}

/** Bound the number of live documents. Don't offer a partial comparison
 *  when the selection includes standalone shapes or hidden work. */
export function comparisonIds(s: State) {
  const { selectedIds, lastComparison } = s
  const ids = selectedIds.length === 1 && lastComparison?.includes(selectedIds[0]!) ? lastComparison : selectedIds
  if (ids.length < 2 || ids.length > 4 || !ids.every((id) => comparisonFrame(s, id))) return null
  return ids
}
