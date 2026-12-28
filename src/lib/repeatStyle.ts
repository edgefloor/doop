import { TONDO_ATTR } from '../../shared/tondoAttrs'
import { aliasOf } from '../../shared/designTokens'
import { elementPath, readDocument } from './layers'

const PROPERTIES = {
  typography: [
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'line-height',
    'letter-spacing',
    'text-transform',
  ],
  ink: ['color'],
  fill: ['background-color'],
  radius: ['border-radius'],
  shadow: ['box-shadow'],
  opacity: ['opacity'],
}

export type StyleGroup = keyof typeof PROPERTIES
export interface StyleSample {
  values: Record<string, string>
  inline: Record<string, string>
}

interface StyleTarget {
  selector: string
  name: string
}

const excluded =
  [TONDO_ATTR.locked, TONDO_ATTR.hidden, TONDO_ATTR.component, TONDO_ATTR.instance]
    .map((attr) => `[${attr}]`)
    .join(',') + ',[hidden],template,svg'

function signature(el: Element) {
  return [...el.classList].sort().join(' ')
}

function plainText(el: Element) {
  return !el.childElementCount && !!el.textContent?.trim()
}

/** Like Select matching layers, but never cross a component boundary or
 * include nested containers that could carry the source along with them. */
export function stylePeers(html: string, selector: string) {
  const doc = readDocument(html)
  let source
  try {
    source = doc.querySelector(selector)
  } catch {
    return
  }
  if (!source || !doc.body.contains(source) || source.closest(excluded)) return
  const tag = source.tagName
  const classes = signature(source)
  const text = plainText(source)
  const peers: Element[] = []
  const candidates = classes ? doc.body.getElementsByClassName(classes) : doc.body.getElementsByTagName(tag)
  for (const candidate of candidates) {
    if (
      candidate === source ||
      candidate.tagName !== tag ||
      signature(candidate) !== classes ||
      plainText(candidate) !== text ||
      candidate.closest(excluded) ||
      candidate.contains(source) ||
      source.contains(candidate)
    )
      continue
    peers.push(candidate)
    // Keep a bounded, explicitly labelled review even on a large imported page.
    if (peers.length > 100) break
  }
  if (!peers.length) return
  return {
    text,
    role: tag.toLowerCase() + (classes ? '.' + classes.replaceAll(' ', '.') : ''),
    count: peers.length,
    targets(): StyleTarget[] {
      return peers.slice(0, 100).map((el) => {
        const path = elementPath(el)
        const name =
          el.getAttribute(TONDO_ATTR.name) ||
          el.getAttribute('alt') ||
          el.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ||
          el.id ||
          tag.toLowerCase()
        return { selector: path, name }
      })
    },
  }
}

export function repeatProperties(text: boolean) {
  return Object.entries(PROPERTIES).flatMap(([group, names]) =>
    text || (group !== 'typography' && group !== 'ink') ? names : [],
  )
}

/** Only write differences. Equal computed values stay inherited, except
 * when the designer is sharing an explicit variable binding. */
export function styleDifferences(source: StyleSample, target: StyleSample) {
  const changes = new Map<StyleGroup, Record<string, string>>()
  for (const group of Object.keys(PROPERTIES) as StyleGroup[]) {
    const patch: Record<string, string> = {}
    for (const name of PROPERTIES[group]) {
      const current = source.values[name]
      if (!current) continue
      const authored = source.inline[name] ?? ''
      const variable = aliasOf(authored)
      if (variable && variable === aliasOf(target.inline[name] ?? '')) continue
      if (!variable && target.values[name] === current) continue
      patch[name] = variable ? authored : current
    }
    if (Object.keys(patch).length) changes.set(group, patch)
  }
  return changes
}
