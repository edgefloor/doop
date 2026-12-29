import type { CssDeclaration, HandoffInfo } from '../lib/frameBridge'
import { designRect } from './bleed'
import { cssPath } from './geometry'
import { colorAlphaOf } from './cssValues'
import { isLocked, styleTarget } from './dom'
import { flexAlignment } from './inspect'
import { holdStill, releaseStill, vOutlineSheet } from './sheets'
import { isTextBlock } from './text'

const sides = ['top', 'right', 'bottom', 'left']

// Read a small allowlist from the selected element itself. CSSOM serializes
// shorthands when possible. An empty shorthand means we need the individual
// sides or axes, never a guess based on one representative value.
function group(cs: CSSStyleDeclaration) {
  const declarations: CssDeclaration[] = []
  function add(property: string, ...defaults: string[]) {
    const value = cs.getPropertyValue(property)
    if (!value || defaults.includes(value)) return false
    // A single layer may contain the frame's whole embedded image. Drop
    // the entire value, including any gradient mixed with a URL.
    if (/(?:url|image(?:-set)?|src)\s*\(|(?:https?|blob|data|file):/i.test(value)) return false
    declarations.push({ property, value: /^(align|justify)-/.test(property) ? flexAlignment(value) : value })
    return true
  }
  return { declarations, add }
}

function layout(cs: CSSStyleDeclaration) {
  const { declarations, add } = group(cs)
  add('display')
  add('position', 'static')
  add('box-sizing', 'content-box')
  for (const axis of ['width', 'height']) {
    add(axis, 'auto')
    add('min-' + axis, 'auto', '0px')
    add('max-' + axis, 'none')
  }
  add('aspect-ratio', 'auto')
  add('overflow', 'visible')
  const flex = cs.display.endsWith('flex')
  const grid = cs.display.endsWith('grid')
  if (flex) {
    add('flex-direction', 'row')
    add('flex-wrap', 'nowrap')
  }
  if (grid) {
    add('grid-template-columns', 'none')
    add('grid-template-rows', 'none')
    add('grid-template-areas', 'none')
    add('grid-auto-flow', 'row')
    add('justify-items', 'normal', 'legacy')
  }
  if (flex || grid) {
    add('justify-content', 'normal')
    add('align-items', 'normal')
    add('align-content', 'normal')
  }
  return declarations
}

function spacing(cs: CSSStyleDeclaration) {
  const { declarations, add } = group(cs)
  for (const property of ['padding', 'margin']) {
    if (add(property, '0px')) continue
    for (const side of sides) add(property + '-' + side, '0px')
  }
  if (/(flex|grid)$/.test(cs.display) && !add('gap', 'normal', '0px')) {
    add('row-gap', 'normal', '0px')
    add('column-gap', 'normal', '0px')
  }
  return declarations
}

function appearance(cs: CSSStyleDeclaration) {
  const { declarations, add } = group(cs)
  if (colorAlphaOf(cs.backgroundColor) > 0) add('background-color')
  if (add('background-image', 'none')) {
    add('background-size', 'auto')
    add('background-position', '0% 0%')
    add('background-repeat', 'repeat')
  }
  const borders = sides.filter((side) => parseFloat(cs.getPropertyValue('border-' + side + '-width')) > 0)
  if (borders.length !== sides.length || !add('border')) {
    for (const side of borders) {
      const property = 'border-' + side
      if (add(property)) continue
      for (const part of ['width', 'style', 'color']) add(property + '-' + part)
    }
  }
  if (!add('border-radius', '0px')) {
    for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left'])
      add('border-' + corner + '-radius', '0px')
  }
  add('box-shadow', 'none')
  add('opacity', '1')
  add('filter', 'none')
  add('backdrop-filter', 'none')
  add('mix-blend-mode', 'normal')
  return declarations
}

function typography(cs: CSSStyleDeclaration) {
  const { declarations, add } = group(cs)
  add('color')
  add('font-family')
  add('font-size')
  add('font-weight')
  add('font-style', 'normal')
  add('line-height', 'normal')
  add('letter-spacing', 'normal', '0px')
  add('word-spacing', 'normal', '0px')
  add('white-space', 'normal')
  add('text-align', 'start')
  add('text-transform', 'none')
  add('text-decoration-line', 'none')
  add('text-shadow', 'none')
  return declarations
}

export function handoff(selector: unknown): HandoffInfo | null {
  const el = styleTarget(selector)
  if (!el || el === document.documentElement) return null
  // Read every live CSSOM value before restoring the editor's wireframe.
  const outlines = vOutlineSheet
  if (!outlines || outlines.disabled || !document.adoptedStyleSheets.includes(outlines)) return snapshot(el)
  holdStill()
  try {
    outlines.disabled = true
    return snapshot(el)
  } finally {
    outlines.disabled = false
    releaseStill()
  }
}

function snapshot(el: Element): HandoffInfo {
  const cs = getComputedStyle(el)
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id,
    classes: Array.from(el.classList),
    parent: el.parentElement && el.parentElement !== document.body ? cssPath(el.parentElement) : null,
    rect: designRect(el),
    locked: isLocked(el),
    layout: layout(cs),
    spacing: spacing(cs),
    appearance: appearance(cs),
    typography: el.matches('button,input,textarea,select') || isTextBlock(el) ? typography(cs) : [],
  }
}
