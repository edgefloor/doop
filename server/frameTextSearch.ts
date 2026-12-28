import { defaultTreeAdapter as tree, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { isElementId } from '../shared/elementId.ts'
import { TONDO_ATTR } from '../shared/tondoAttrs.ts'
import { parse } from './workBudget.ts'

const SKIP = new Set(
  `script style noscript template title textarea iframe noembed noframes object canvas xmp plaintext
   audio video datalist defs desc metadata symbol`.split(/\s+/),
)
const BLOCK = new Set(
  `address article aside blockquote button caption dd details dialog div dl dt fieldset figcaption figure footer form
   h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section summary table td th tr ul text`.split(/\s+/),
)
const HIDDEN = new Set(['hidden', TONDO_ATTR.hidden, TONDO_ATTR.defs])

interface Run {
  node: Tree.TextNode
  end: number
}

interface Match {
  snippet: string
  elementId?: string
}

/** Inline markup can split a word. Only authored whitespace and line breaks add spaces.
 *  A null stack entry ends a block, keeping unrelated labels out of the same snippet. */
function* textBlocks(body: Tree.Element) {
  const stack: (Tree.ChildNode | null)[] = [body]
  let text = ''
  let runs: Run[] = []
  let space = false
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node && tree.isTextNode(node)) {
      const value = node.value.replace(/\s+/gu, ' ')
      const words = value.trim()
      if (words) {
        if (text && (space || value.startsWith(' '))) text += ' '
        text += words
        runs.push({ node, end: text.length })
      }
      space = value.endsWith(' ')
      continue
    }
    if (node && !tree.isElementNode(node)) continue
    if (node && (SKIP.has(node.tagName) || node.attrs.some(({ name }) => HIDDEN.has(name)))) continue
    if (node === null || BLOCK.has(node.tagName)) {
      if (text) yield { text, runs }
      text = ''
      runs = []
      space = false
      if (node === null) continue
      stack.push(null)
    }
    if (node.tagName === 'br') space = true
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!)
  }
  if (text) yield { text, runs }
}

/** The closest stamped element containing the entire match, even across styled runs. */
function containingId(runs: Run[], start: number, end: number): string | undefined {
  const first = runs.find((run) => run.end > start)!.node
  const last = runs.find((run) => run.end >= end)!.node
  const parents = new Set<Tree.Element>()
  for (let el = first.parentNode; el && tree.isElementNode(el); el = el.parentNode) parents.add(el)
  for (let el = last.parentNode; el && tree.isElementNode(el); el = el.parentNode) {
    if (!parents.has(el)) continue
    const id = el.attrs.find(({ name }) => name === TONDO_ATTR.id)?.value
    if (isElementId(id)) return id
  }
}

function snippet(text: string, start: number, end: number): string {
  if (text.length <= 200) return text
  const context = Math.floor((198 - (end - start)) / 2)
  let left = Math.max(0, start - context)
  let right = Math.min(text.length, end + context)
  // Keep the cuts outside surrogate pairs.
  if (/[\uDC00-\uDFFF]/u.test(text.charAt(left))) left++
  if (/[\uD800-\uDBFF]/u.test(text.charAt(right - 1))) right--
  return (left ? '…' : '') + text.slice(left, right).trim() + (right < text.length ? '…' : '')
}

/** Search a caller-bounded frame without running scripts or resolving styles. */
export function searchFrameText(html: string, query: string): { matches: Match[]; truncated: boolean } {
  const matches: Match[] = []
  const needle = query.trim().replace(/\s+/gu, ' ')
  if (!needle) return { matches, truncated: false }
  const root = parse(html).childNodes.find(tree.isElementNode)
  const body = root?.childNodes.find((node) => tree.isElementNode(node) && node.tagName === 'body')
  if (!body || !tree.isElementNode(body)) return { matches, truncated: false }

  // Unicode case-insensitive matching preserves offsets even when lowercasing would change the length.
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  for (const { text, runs } of textBlocks(body)) {
    for (const hit of text.matchAll(pattern)) {
      if (matches.length === 3) return { matches, truncated: true }
      const end = hit.index + hit[0].length
      const elementId = containingId(runs, hit.index, end)
      const match: Match = { snippet: snippet(text, hit.index, end) }
      if (elementId) match.elementId = elementId
      matches.push(match)
    }
  }
  return { matches, truncated: false }
}
