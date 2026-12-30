import type { AgentFocus, Frame } from '../shared/types.ts'
import { MAX_LAYER_SELECTOR_CHARS, elementIdSelector, isElementId } from '../shared/elementId.ts'
import { TONDO_ATTR } from '../shared/tondoAttrs.ts'
import type { FrameInspection } from './screenshot.ts'
import type { ReportPoint } from './actions/effects.ts'
import { attrOf, kidsOf } from './componentEngine.ts'
import { pathTo } from './elementPath.ts'
import { WORKER_THRESHOLD } from './frameThread.ts'
import { optional, parse } from './workBudget.ts'
import { htmlLoaded, loadedHtmlLength } from './frameHtml.ts'

function version({ updatedAt, rendered }: Frame) {
  return { updatedAt, rendered }
}

export function readFocus(frame: Frame): AgentFocus {
  return { kind: 'read', ...version(frame) }
}

export function scopedFocus(frame: Frame, scope: { elementId?: string; x?: number; y?: number }): AgentFocus {
  const { elementId, x, y } = scope
  if (isElementId(elementId)) return { kind: 'element', ...version(frame), selector: elementIdSelector(elementId) }
  if (x != null && y != null) return { kind: 'read', ...version(frame), point: { x, y } }
  return readFocus(frame)
}

// Use the existing inspection. An automatic outline or an ambiguous match
// describes the frame as a whole. Never broadcast an agent's query or text.
export function reportInspection(report: ReportPoint | void, inspection: FrameInspection) {
  if (!report || inspection.elements.length !== 1) return
  const match = inspection.elements[0]
  if (!match?.matched) return
  const { x, y, width, height } = match.rect
  const left = Math.max(0, x)
  const top = Math.max(0, y)
  const right = Math.min(inspection.document.width, x + width)
  const bottom = Math.min(inspection.document.height, y + height)
  if (right > left && bottom > top) report({ x: (left + right) / 2, y: (top + bottom) / 2 })
}

// An exact source edit has a known range in the committed document. Resolve
// the innermost containing element once, without launching a browser or
// touching the document. Large or nonvisual edits retain frame-level focus.
export function editFocus(frame: Frame, start: number, end: number): AgentFocus | undefined {
  if (end < start || !htmlLoaded(frame) || loadedHtmlLength(frame) > WORKER_THRESHOLD) return
  const doc = optional(() => parse(frame.html, { sourceCodeLocationInfo: true }))
  if (!doc) return
  const root = kidsOf(doc).find((el) => el.tagName === 'html')
  const body = root && kidsOf(root).find((el) => el.tagName === 'body')
  if (!body) return
  let node = body
  for (;;) {
    const child = kidsOf(node).find((el) => {
      const loc = el.sourceCodeLocation
      // Deleting a node leaves its next sibling at the start offset.
      // Only a surviving parent can own that empty range.
      return (
        loc &&
        loc.startOffset <= start &&
        loc.endOffset >= end &&
        (start !== end || (loc.startOffset < start && loc.endOffset > start))
      )
    })
    if (!child) break
    if (
      !/^[a-z][a-z0-9-]*$/i.test(child.tagName) ||
      ['style', 'script', 'template', 'tondo-use'].includes(child.tagName)
    )
      return
    node = child
  }
  if (node === body) return
  const id = attrOf(node, TONDO_ATTR.id)
  const selector = isElementId(id) ? elementIdSelector(id) : pathTo(node)
  if (selector && selector.length <= MAX_LAYER_SELECTOR_CHARS) return { kind: 'element', ...version(frame), selector }
}
