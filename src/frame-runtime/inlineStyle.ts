import { parseStyle } from '../../shared/components'
import { bleedSheet } from './bleed'
import { logicalNames } from './cssValues'
import { protoSheet } from './proto'
import { repeatSheet, stillSheet, vCursorSheet, vOutlineSheet, vSheet } from './sheets'
import type { StylePatch } from './types'

/* the longhands a declaration sets: a rule may mark only one side of a
   shorthand !important, and the CSSOM reports priority per longhand */
function longhandsOf(name: string, value: string): string[] {
  const probe = document.createElement('div').style
  probe.setProperty(name, value)
  const names: string[] = []
  for (let i = 0; i < probe.length; i++) names.push(probe[i]!)
  if (!names.length) names.push(name)
  // A rule may name the same box side logically. Which logical side maps to
  // a physical one depends on the writing mode, so every candidate counts:
  // an !important the edit did not need is harmless, a missed one is not.
  for (let n = names.length - 1; n >= 0; n--) {
    for (const logical of logicalNames(names[n]!)) names.push(logical)
  }
  return names
}

function ruleOutranksInline(rules: CSSRuleList, el: Element, names: string[]): boolean {
  for (const rule of rules) {
    const styled = rule as CSSStyleRule
    if (styled.selectorText && styled.style) {
      // "all" is its own entry in the CSSOM, never expanded into longhands
      let marked = styled.style.getPropertyPriority('all') === 'important'
      for (let n = 0; n < names.length && !marked; n++)
        marked = styled.style.getPropertyPriority(names[n]!) === 'important'
      if (!marked) continue
      try {
        if (el.matches(styled.selectorText)) return true
      } catch {
        /* a selector this engine cannot match */
      }
      continue
    }
    const grouping = rule as CSSMediaRule & CSSImportRule
    if (grouping.media && grouping.media.mediaText && !matchMedia(grouping.media.mediaText).matches) continue
    let inner: CSSRuleList | null = null
    try {
      inner = grouping.styleSheet ? grouping.styleSheet.cssRules : grouping.cssRules
    } catch {
      /* cross-origin import */
    }
    if (inner && ruleOutranksInline(inner, el, names)) return true
  }
  return false
}

/* A design's own rule marked !important beats a plain inline declaration,
   so an edit written the usual way would change nothing on screen. True
   when a rule matching el declares any of the edit's longhands that way.
   Sheets a design script adopted count like its <style> tags; our own (the
   adopted ones by identity, the editing tag by its mark) never do, and a
   cross-origin sheet cannot be read and is passed over. */
function isRuntimeSheet(sheet: CSSStyleSheet): boolean {
  const owner = sheet.ownerNode as Element | null
  return (
    sheet === repeatSheet ||
    sheet === vSheet ||
    sheet === vOutlineSheet ||
    sheet === vCursorSheet ||
    sheet === bleedSheet ||
    sheet === stillSheet ||
    sheet === protoSheet ||
    !!(owner && owner.hasAttribute && owner.hasAttribute('data-v-edit'))
  )
}

export function sheetOutranksInline(el: Element, name: string, value: string): boolean {
  const names = longhandsOf(name, value)
  const sheets = (Array.prototype.slice.call(document.styleSheets) as CSSStyleSheet[]).concat(
    document.adoptedStyleSheets || [],
  )
  for (const sheet of sheets) {
    if (sheet.disabled || isRuntimeSheet(sheet)) continue
    if (sheet.media && sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches) continue
    let rules: CSSRuleList | null = null
    try {
      rules = sheet.cssRules
    } catch {
      /* cross-origin */
    }
    if (rules && ruleOutranksInline(rules, el, names)) return true
  }
  return false
}

const layoutShorthands = {
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  'flex-flow': ['flex-direction', 'flex-wrap'],
  gap: ['row-gap', 'column-gap'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
}
const layoutLonghands = new Set(Object.values(layoutShorthands).flat())

/** CSSOM leaves empty longhands when one part of a var() shorthand is
 * overridden. They still render in memory but disappear on serialization.
 * Keep the original shorthand ahead of the explicit overrides instead. */
export function preserveLayoutTokens(el: Element & ElementCSSInlineStyle, source: string, patch?: StylePatch) {
  if (!/(?:flex(?:-flow)?|gap|padding)\s*:[^;]*var\(/i.test(source)) return
  const declarations = parseStyle(source)
  const style = el.style
  let prefix = ''
  for (const [name, properties] of Object.entries(layoutShorthands)) {
    if (
      patch?.[name] !== undefined ||
      style.getPropertyValue(name) ||
      properties.every((key) => style.getPropertyValue(key))
    )
      continue
    const shorthand = declarations.get(name)
    if (!shorthand || !/var\(/i.test(shorthand)) continue
    prefix += `${name}: ${shorthand}; `
    for (const key of properties) {
      if (!style.getPropertyValue(key)) style.removeProperty(key)
    }
  }
  if (prefix) el.setAttribute('style', prefix + style.cssText)
}

/* "context" is the element whose place in the document decides which rules
   apply, when el itself is detached (a run in a copied fragment). */
export function patchStyle(
  el: Element & ElementCSSInlineStyle,
  styles: StylePatch,
  original?: CSSStyleDeclaration | null,
  context?: Element,
): void {
  const style = el.style
  const source = el.getAttribute('style') ?? ''
  for (const k in styles) {
    if (!Object.prototype.hasOwnProperty.call(styles, k)) continue
    if (styles[k] === null || styles[k] === '') style.removeProperty(k)
    else {
      const value = String(styles[k])
      // Returning to a gesture's original value must also restore its priority.
      let priority = original && styles[k] === original.getPropertyValue(k) ? original.getPropertyPriority(k) : ''
      if (!priority && layoutLonghands.has(k)) priority = style.getPropertyPriority(k)
      if (!priority && sheetOutranksInline(context || el, k, value)) priority = 'important'
      style.setProperty(k, value, priority)
    }
  }
  preserveLayoutTokens(el, source, styles)
}
