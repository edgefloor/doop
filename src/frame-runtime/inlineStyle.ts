import { splitCss } from '../lib/fillOpacity'
import { bleedSheet } from './bleed'
import { logicalNames } from './cssValues'
import { cssPath } from './geometry'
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

// Element.matches has no nesting context. Resolve each branch against its
// enclosing selector, including implicit descendants and nested media rules.
function nestedSelector(parent: string, selector: string) {
  if (!parent || !selector) return selector || parent
  if (selector === '&') return parent
  // Repeated & in deeply nested design CSS can expand exponentially.
  const copies = 1 + (selector.match(/[&,]/g)?.length ?? 0)
  if (parent.length * copies > 65536) return null
  const scope = ':is(' + parent + ')'
  return splitCss(selector)
    .map((branch) => {
      let nested = false
      const resolved = branch.replace(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|&/g, (token) => {
        if (token !== '&') return token
        nested = true
        return scope
      })
      return nested ? resolved : scope + ' ' + branch
    })
    .join(', ')
}

// Delegate query evaluation to the browser. Only probe a matching important
// rule, on the element itself, without changing its markup or the design CSS.
function containersMatch(rule: CSSRule, el: Element) {
  if (typeof CSSContainerRule === 'undefined') return true
  for (let parent = rule.parentRule; parent; parent = parent.parentRule) {
    if (!(parent instanceof CSSContainerRule)) continue
    const probe = new CSSStyleSheet()
    probe.replaceSync(`@container ${parent.conditionText} { ${cssPath(el)} { --tondo-query: 1 } }`)
    const previous = [...document.adoptedStyleSheets]
    try {
      document.adoptedStyleSheets = [...previous, probe]
      if (getComputedStyle(el).getPropertyValue('--tondo-query').trim() !== '1') return false
    } finally {
      document.adoptedStyleSheets = previous
    }
  }
  return true
}

function ruleOutranksInline(rules: CSSRuleList, el: Element, names: string[], parent = ''): boolean {
  for (const rule of rules) {
    const styled = rule as CSSStyleRule
    const selector = nestedSelector(parent, styled.selectorText)
    if (selector === null) continue
    if (selector && styled.style) {
      // "all" is its own entry in the CSSOM, never expanded into longhands
      let marked = styled.style.getPropertyPriority('all') === 'important'
      for (let n = 0; n < names.length && !marked; n++)
        marked = styled.style.getPropertyPriority(names[n]!) === 'important'
      if (marked) {
        try {
          if (el.matches(selector) && containersMatch(rule, el)) return true
        } catch {
          /* a selector this engine cannot match */
        }
      }
    }
    const grouping = rule as CSSMediaRule & CSSImportRule
    if (grouping.media && grouping.media.mediaText && !matchMedia(grouping.media.mediaText).matches) continue
    let inner: CSSRuleList | null = null
    try {
      inner = grouping.styleSheet ? grouping.styleSheet.cssRules : grouping.cssRules
    } catch {
      /* cross-origin import */
    }
    if (inner?.length && ruleOutranksInline(inner, el, names, selector)) return true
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

// Unlike a property map, an ordered list keeps repeated declarations and
// their priorities. Split only at top level, including in custom properties.
function* inlineDeclarations(source: string) {
  let start = 0
  let depth = 0
  let quote = ''
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (char === '\\') i++
    else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 1
    } else if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char) && depth) depth--
    else if (char === ';' && !depth) {
      yield source.slice(start, i)
      start = i + 1
    }
  }
  yield source.slice(start)
}

/** Overriding one part of a var() shorthand leaves empty longhands in
 * cssText. Replay the affected declarations individually: serializing them
 * together can merge logical sides across a physical shorthand. */
export function preserveLayoutTokens(el: Element & ElementCSSInlineStyle, source: string, patch?: StylePatch) {
  if (!/var\(/i.test(source) || !/padding|flex|gap/i.test(source)) return
  const before = document.createElement('div').style
  before.cssText = source
  const names = Array.from(before)
  const pending = new Set(names.filter((key) => layoutLonghands.has(key) && !before.getPropertyValue(key)))
  const overrides = new Set<string>()
  // Two different var() shorthands can have identical empty longhands.
  for (const [name, keys] of Object.entries(layoutShorthands)) {
    if (patch?.[name] === undefined) continue
    for (const key of keys) {
      pending.delete(key)
      overrides.add(key)
    }
  }
  if (!pending.size) return

  // Keep the entire declaration order, including resets such as `all`.
  // On cancel a pending longhand can be absent, with the original shorthand
  // once again supplying it. Unrelated live changes still belong to the page.
  const style = el.style
  const current = new Set(Array.from(style))
  for (const key of new Set([...names, ...current])) {
    // After removal getPropertyValue can return the fallback from `all`.
    const value = current.has(key) ? style.getPropertyValue(key) : ''
    if (
      value !== before.getPropertyValue(key) ||
      (value && style.getPropertyPriority(key) !== before.getPropertyPriority(key))
    )
      overrides.add(key)
  }
  if (!overrides.size) {
    el.setAttribute('style', source)
    return
  }
  const declarations: string[] = []
  const probe = document.createElement('div').style
  const replayed = new Set<string>()
  for (const part of inlineDeclarations(source)) {
    probe.cssText = part
    const keys = Array.from(probe)
    if (!keys.length) continue
    // A plain padding shorthand can precede a logical override even when
    // the pending token is in gap. Keep both shorthands in their original
    // positions and append only the edited side. A removal must still win.
    const keep =
      keys.length > 1 &&
      (keys.some((key) => pending.has(key)) ||
        (keys.every((key) => current.has(key) && layoutLonghands.has(key)) && keys.some((key) => !overrides.has(key))))
    if (!keep && keys.some((key) => overrides.has(key))) {
      for (const key of keys) replayed.delete(key)
      continue
    }
    declarations.push(probe.cssText)
    for (const key of keys) replayed.add(key)
  }
  // Strip replayed declarations off the detached copy, never the live layer.
  probe.cssText = style.cssText
  for (const key of replayed) {
    if (!overrides.has(key)) probe.removeProperty(key)
  }
  // With an inline `all` reset Chromium can omit even an explicit override
  // from cssText. Read the edited longhands directly while they still exist.
  for (const key of overrides) {
    if (!current.has(key)) continue
    const value = style.getPropertyValue(key)
    if (value) probe.setProperty(key, value, style.getPropertyPriority(key))
  }
  el.setAttribute('style', [...declarations, probe.cssText].join(' ').trim())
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
