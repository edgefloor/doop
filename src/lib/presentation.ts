import { MAX_PDF_FRAMES } from '../../shared/pdfLimits'
import type { Frame } from '../../shared/types'

/** A presentation is an ordered set of live frames on an existing canvas.
 *  Only ids travel in the link. The room still decides what the viewer can
 *  read. A frame parameter resumes a visit without changing the order. */
export function presentationPath(canvasId: string, ids: readonly string[], current?: string): string {
  const params = new URLSearchParams()
  for (const id of ids) params.append('slide', id)
  if (current && current !== ids[0]) params.set('frame', current)
  return `/c/${encodeURIComponent(canvasId)}/proto?${params}`
}

/** Absent means an ordinary prototype. An empty or stale presentation must
 *  never silently become a tour of the whole canvas. Bound it to the same
 *  checklist that created the link. */
export function presentationSlides(query: URLSearchParams, frames: readonly Frame[]): Frame[] | undefined {
  const ids = query.getAll('slide')
  if (!ids.length) return undefined
  if (ids.length > MAX_PDF_FRAMES) return []
  const byId = new Map(frames.map((frame) => [frame.id, frame]))
  const slides: Frame[] = []
  for (const id of new Set(ids)) {
    const frame = byId.get(id)
    if (frame && !frame.hidden) slides.push(frame)
  }
  return slides
}

/** The link keeps all ids, while slides contains their first visible occurrences
 *  in link order. If a visit vanished, look ahead from its original position,
 *  then back to the last survivor. An unknown id starts at the beginning. */
export function presentationSlide(ids: readonly string[], slides: readonly Frame[], requested: string | null) {
  const at = requested === null ? -1 : ids.indexOf(requested)
  return slides.find((slide) => ids.indexOf(slide.id) >= at) ?? slides.at(-1)
}
