import type { ElementInfo } from '../lib/frameBridge'

/* A contrast reading needs the same backdrop under the whole run. Keep to
   ordinary HTML boxes whose paint can be accounted for by a background and
   group opacity. The editor decides whether those colors resolve to an
   opaque base; the iframe's canvas itself supplies no known color. */

const TRANSPARENT = 'rgba(0, 0, 0, 0)'

function generated(el: Element, pseudo: string): boolean {
  const cs = getComputedStyle(el, pseudo)
  return cs.content !== 'none' && cs.content !== 'normal' && cs.display !== 'none'
}

function plainInk(cs: CSSStyleDeclaration): boolean {
  return (
    (!cs.webkitTextFillColor || cs.webkitTextFillColor === cs.color) &&
    (!cs.webkitTextStrokeWidth || cs.webkitTextStrokeWidth === '0px') &&
    cs.textShadow === 'none' &&
    cs.textDecorationLine === 'none' &&
    cs.textEmphasisStyle === 'none'
  )
}

// A fixed glyph fill or first-line/letter color can agree with the ordinary
// color now without following the next edit. Keep the current reading, but
// only predict a change when all the glyphs are known to follow it.
function followsColor(el: HTMLElement): boolean {
  function fixed(style: CSSStyleDeclaration) {
    const fill = style.webkitTextFillColor
    return fill && fill !== 'currentcolor'
  }
  for (let box: HTMLElement | null = el; box; box = box.parentElement) {
    if (fixed(box.style)) return false
  }
  function targetsRun(selector: string): boolean {
    const pseudo = /::?first-(?:line|letter)\b/i
    if (!pseudo.test(selector)) return false
    // A selector list can mix ordinary and pseudo-element rules. Check only
    // the originating boxes of the latter. Avoid splitting nested or escaped lists.
    // The stylesheet and closest() resolve :scope against different roots.
    if (/&|:scope\b/i.test(selector) || (selector.includes(',') && /[([\\]/.test(selector))) return true
    return selector.split(',').some((part) => {
      const index = part.search(pseudo)
      if (index < 0) return false
      const origin = part.slice(0, index).trimStart()
      return !!el.closest(!origin || /[\s>+~]$/.test(origin) ? origin + '*' : origin)
    })
  }
  let remaining = 1024
  function clear(rules: CSSRuleList, onRun = false): boolean {
    for (const rule of rules) {
      if (--remaining < 0 || rule instanceof CSSImportRule) return false
      const { style, selectorText, cssRules } = rule as CSSStyleRule
      const run = onRun || (!!selectorText && targetsRun(selectorText))
      if (run && style?.color) return false
      if (style && fixed(style)) {
        // Nested selectors and pseudo-elements cannot be tested with closest.
        if (!selectorText || /&|:scope\b|::|:first-(line|letter)/i.test(selectorText) || el.closest(selectorText))
          return false
      }
      if (cssRules && !clear(cssRules, run)) return false
    }
    return true
  }
  try {
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      if (!sheet.disabled && !clear(sheet.cssRules)) return false
    }
    return true
  } catch {
    // Cross-origin sheets may also set the fill.
    return false
  }
}

// A first line or letter can be styled on the enclosing block, even when
// the inspected text belongs to a span inside it.
function changesInk(el: Element, cs: CSSStyleDeclaration, pseudo: string): boolean {
  const run = getComputedStyle(el, pseudo)
  return (
    run.fontSize !== cs.fontSize ||
    run.fontWeight !== cs.fontWeight ||
    run.color !== cs.color ||
    run.backgroundColor !== TRANSPARENT ||
    run.backgroundImage !== 'none' ||
    !plainInk(run)
  )
}

// Also apply this to disjoint siblings. Effects, generated content and
// top-layer backdrops can paint outside an element's measured rectangle.
function plainBox(el: Element, cs: CSSStyleDeclaration): boolean {
  const reflection = cs.getPropertyValue('-webkit-box-reflect')
  return (
    el instanceof HTMLElement &&
    !el.shadowRoot &&
    el.localName !== 'dialog' &&
    !el.hasAttribute('popover') &&
    cs.animationName === 'none' &&
    /^(block|inline|inline-block|flow-root|flex|inline-flex|grid|inline-grid)$/.test(cs.display) &&
    cs.appearance === 'none' &&
    cs.content === 'normal' &&
    cs.boxShadow === 'none' &&
    cs.outlineStyle === 'none' &&
    cs.borderImageSource === 'none' &&
    cs.filter === 'none' &&
    (!reflection || reflection === 'none') &&
    cs.columnCount === 'auto' &&
    cs.columnWidth === 'auto' &&
    plainInk(cs) &&
    !generated(el, '::before') &&
    !generated(el, '::after') &&
    !changesInk(el, cs, '::first-letter') &&
    !changesInk(el, cs, '::first-line')
  )
}

function covers(el: Element, cs: CSSStyleDeclaration, text: DOMRect): boolean {
  if (
    cs.visibility !== 'visible' ||
    cs.contentVisibility !== 'visible' ||
    cs.backgroundImage !== 'none' ||
    cs.backgroundClip !== 'border-box' ||
    cs.backgroundBlendMode !== 'normal' ||
    cs.mixBlendMode !== 'normal' ||
    cs.backdropFilter !== 'none' ||
    cs.maskImage !== 'none' ||
    (cs.webkitMaskBoxImageSource && cs.webkitMaskBoxImageSource !== 'none') ||
    cs.clipPath !== 'none' ||
    cs.clip !== 'auto' ||
    cs.contain !== 'none' ||
    !/^\d+(?:\.\d+)?px$/.test(cs.borderRadius) ||
    cs.transform !== 'none' ||
    cs.translate !== 'none' ||
    cs.rotate !== 'none' ||
    cs.scale !== 'none' ||
    cs.offsetPath !== 'none' ||
    cs.zoom !== '1' ||
    Number(cs.zIndex) < 0 ||
    !/^(visible|hidden|clip)$/.test(cs.overflow)
  )
    return false

  // With an unpainted root, the body's background is propagated to the
  // canvas, outside the body's opacity group. Absolutely positioned text
  // can also be inside the viewport while these boxes have no height.
  const root = document.documentElement
  const canvas = el === root || (el === document.body && getComputedStyle(root).backgroundColor === TRANSPARENT)
  if (canvas && cs.opacity !== '1') return false
  const radius = parseFloat(cs.borderRadius)
  if (canvas && !radius && cs.borderWidth === '0px' && cs.overflow === 'visible') return true

  const boxes = el.getClientRects()
  const box = boxes[0]
  if (!box || boxes.length !== 1) return false
  // A uniform radius can only cut into the four corner squares. Stay
  // entirely in the central horizontal or vertical strip of a rounded card.
  return (
    ((text.left >= box.left + radius && text.right <= box.right - radius) ||
      (text.top >= box.top + radius && text.bottom <= box.bottom - radius)) &&
    text.left >= box.left + parseFloat(cs.borderLeftWidth) &&
    text.top >= box.top + parseFloat(cs.borderTopWidth) &&
    text.right <= box.right - parseFloat(cs.borderRightWidth) &&
    text.bottom <= box.bottom - parseFloat(cs.borderBottomWidth)
  )
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

export function textPaint(el: HTMLElement): ElementInfo['textPaint'] {
  const node = el.firstChild
  if (!(node instanceof Text) || node.nextSibling || node.length > 4096 || !node.data.trim()) return
  const range = document.createRange()
  range.selectNodeContents(node)
  const text = range.getBoundingClientRect()
  if (
    !text.width ||
    !text.height ||
    text.left < 0 ||
    text.top < 0 ||
    text.right > innerWidth ||
    text.bottom > innerHeight
  )
    return

  // Hit testing misses pointer-events:none and a few sample points can miss
  // a narrow overlay. Check sibling boxes and their overflowing descendants,
  // giving up on busy designs instead of scanning an unbounded document.
  let remaining = 128
  let characters = 8192
  function clear(other: Node): boolean {
    if (--remaining < 0) return false
    if (other instanceof Text) {
      characters -= other.length
      if (characters < 0) return false
      if (!other.data.trim()) return true
      range.selectNodeContents(other)
      return !overlaps(text, range.getBoundingClientRect())
    }
    if (!(other instanceof Element)) return true
    const cs = getComputedStyle(other)
    if (cs.display === 'none') return true
    if (overlaps(text, other.getBoundingClientRect()) || !plainBox(other, cs)) return false
    for (let child = other.firstChild; child; child = child.nextSibling) if (!clear(child)) return false
    return true
  }

  const layers: NonNullable<ElementInfo['textPaint']> = []
  let branch: Node = node
  for (let box: HTMLElement | null = el; box; box = box.parentElement) {
    if (--remaining < 0) return
    const cs = getComputedStyle(box)
    const opacity = Number(cs.opacity)
    if (!(opacity > 0 && opacity <= 1) || !plainBox(box, cs) || !covers(box, cs, text)) return
    for (let child = box.firstChild; child; child = child.nextSibling) if (child !== branch && !clear(child)) return
    layers.push({ background: cs.backgroundColor, opacity })
    branch = box
  }
  if (branch !== document.documentElement) return
  if (!followsColor(el)) layers[0]!.uncertainFill = true
  return layers
}
