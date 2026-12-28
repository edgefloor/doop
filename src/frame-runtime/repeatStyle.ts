import { TONDO_ATTR } from '../../shared/tondoAttrs'
import type { StyleSample } from '../lib/repeatStyle'
import type { FrameRequests } from './protocol'
import { textMetric } from './text'
import { styleTarget, isLocked } from './dom'
import { holdStill, releaseStill, setRepeatSheet } from './sheets'
import { applyStyle, beginPanelEdit, endStyleEdit, panelEditFor, styleEdit } from './styles'

type Repeat = FrameRequests['tondo:repeat-style']
const protectedLayer = [TONDO_ATTR.hidden, TONDO_ATTR.component, TONDO_ATTR.instance]
  .map((name) => '[' + name + ']')
  .join(',')

// Keep only enough of an observed row to detect script changes. A
// container can hold an entire gallery of embedded image sources.
function layerSignature(el: HTMLElement) {
  return [
    el.className,
    el.getAttribute('style'),
    el.getAttribute(TONDO_ATTR.name),
    el.getAttribute('alt'),
    el.textContent?.trim().slice(0, 80),
  ].join('\n')
}

function inspectLayer(selector: string, properties: string[]) {
  const el = styleTarget(selector)
  if (
    !el ||
    isLocked(el) ||
    el.closest(protectedLayer) ||
    !el.getClientRects().length ||
    document.querySelectorAll(selector).length !== 1
  )
    return null
  const cs = getComputedStyle(el)
  if (cs.visibility !== 'visible') return null
  const sample: StyleSample = { values: {}, inline: {} }
  for (const name of properties) {
    sample.values[name] =
      name === 'line-height' || name === 'letter-spacing'
        ? textMetric(el, el, cs, name === 'line-height' ? 'lineHeight' : 'letterSpacing', name).value
        : cs.getPropertyValue(name)
    sample.inline[name] = el.style.getPropertyValue(name)
  }
  return { el, sample, signature: layerSignature(el) }
}

type Observed = NonNullable<ReturnType<typeof inspectLayer>>
let review: { id: number; layers: Map<string, Observed> } | null = null

export function clearReview() {
  review = null
  setRepeatSheet(null)
}

/** The preview lives only in an adopted sheet. Neither an unrelated save
 * nor a snapshot can pick it up. A render invalidates the entire review. */
export function repeatStyle(request: Repeat['send']): Repeat['reply'] {
  const { id, phase } = request
  if (phase === 'read') {
    clearReview()
    const layers = new Map<string, Observed>()
    const samples = request.selectors.map((selector) => {
      const layer = inspectLayer(selector, request.properties)
      if (layer) layers.set(selector, layer)
      return layer?.sample ?? null
    })
    review = { id, layers }
    return { ok: true, samples }
  }
  if (review?.id !== id) return { ok: false }
  holdStill()
  try {
    setRepeatSheet(null)
    if (phase === 'cancel') {
      review = null
      return { ok: true }
    }
    const { targets } = request
    for (const selector of [request.source, ...targets.map((target) => target.selector)]) {
      const layer = review.layers.get(selector)
      if (
        !layer ||
        styleTarget(selector) !== layer.el ||
        isLocked(layer.el) ||
        layer.el.closest(protectedLayer) ||
        layerSignature(layer.el) !== layer.signature
      )
        return { ok: false }
    }
    if (phase === 'preview') {
      if (!targets.length) return { ok: true }
      // An adopted sheet cannot outrank an inline !important. Never
      // present a partial preview as the result of applying all rows.
      if (
        typeof CSSStyleSheet === 'undefined' ||
        !('adoptedStyleSheets' in document) ||
        targets.some(({ selector, styles }) =>
          Object.keys(styles).some(
            (name) => review?.layers.get(selector)?.el.style.getPropertyPriority(name) === 'important',
          ),
        )
      ) {
        return { ok: true, previewUnavailable: true }
      }
      const sheet = new CSSStyleSheet()
      for (const { selector, styles } of targets) {
        const index = sheet.insertRule(selector + '{}', sheet.cssRules.length)
        const rule = sheet.cssRules[index] as CSSStyleRule
        for (const [name, value] of Object.entries(styles)) rule.style.setProperty(name, value, 'important')
      }
      setRepeatSheet(sheet)
      return { ok: true }
    }
    if (!targets.length || styleEdit) return { ok: false }
    const selectors = targets.map((target) => target.selector)
    beginPanelEdit(selectors)
    const edit = panelEditFor(selectors)
    if (!edit) return { ok: false }
    const ok = targets.every(({ selector, styles }) => applyStyle(selector, styles))
    endStyleEdit(edit.selector, !ok)
    review = null
    return { ok }
  } finally {
    releaseStill()
  }
}
