import { boundOn, chordHint, IS_MAC, type Chord } from './chords'

interface SearchEntry {
  label: string
  group: string
  keys?: readonly Chord[]
  toolKey?: string
  alternate?: string
  alias?: string
}

function fold(text: string) {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize()
    .replace(/\s+/g, ' ')
}

function labelScore(query: string, label: string, group: string) {
  if (label === query || label === query + '…') return 1
  if (label.startsWith(query)) return label.includes(' ') ? 0.9 : 0.95

  // Require word starts for scattered terms, so e.g. "delete it" cannot borrow "it" from Edit.
  const terms = query.split(' ')
  const words = label.split(/[^\p{L}\p{M}\p{N}]+/u)
  const inLabel = (term: string) => words.some((word) => word.startsWith(term))
  if (terms.every(inLabel)) return 0.8
  if (label.includes(query)) return 0.7
  const groupWords = group.split(' ')
  if (terms.every((term) => inLabel(term) || groupWords.some((word) => word.startsWith(term)))) {
    return terms.some(inLabel) ? 0.6 : 0.1
  }
  return 0
}

const aliases = new Map([
  ['⌘', 'cmd'],
  ['command', 'cmd'],
  ['⌃', 'ctrl'],
  ['control', 'ctrl'],
  ['⌥', 'alt'],
  ['option', 'alt'],
  ['opt', 'alt'],
  ['⇧', 'shift'],
  ['−', '-'],
])

// Read both the displayed hint and the query in whole tokens. A final + is itself a key (Ctrl++).
function chordParts(text: string) {
  return text
    .toLowerCase()
    .replace(/[⌘⌃⌥⇧]/g, '$& ')
    .replace(/\+$/, ' plus')
    .split(/[+\s]+/)
    .filter(Boolean)
    .map((part) => aliases.get(part) ?? part)
}

function chordScore(parts: string[], chord: Chord, mac: boolean) {
  const modifiers = chordParts(chordHint(chord, mac))
  const face = modifiers.pop()
  const key = parts.at(-1)
  if (!key) return 0
  if (parts.every((part) => modifiers.includes(part))) return 0.2
  if (key !== face && key !== chord.key?.toLowerCase() && key !== chord.code?.toLowerCase()) return 0
  if (parts.length === 1 && modifiers.length) return 0.3
  return parts.length === modifiers.length + 1 && modifiers.every((part) => parts.includes(part)) ? 1 : 0
}

/** Shared by the command palette and shortcut sheet. Equal scores keep the registry order. */
export function searchScore(query: string, entry: SearchEntry, mac = IS_MAC): number {
  const text = fold(query)
  if (!text) return 1
  if (entry.toolKey?.toLowerCase() === text) return 1
  const group = fold(entry.group)
  let score = labelScore(text, fold(entry.label), group)
  if (entry.alias) score = Math.max(score, labelScore(text, fold(entry.alias), group) * 0.95)
  if (entry.alternate && entry.alternate !== entry.label)
    score = Math.max(score, labelScore(text, fold(entry.alternate), group))
  if (entry.keys) {
    const parts = chordParts(text)
    for (const chord of entry.keys) {
      if (boundOn(chord, mac)) score = Math.max(score, chordScore(parts, chord, mac))
    }
  }
  return score
}

/** Keep menu order within the same rank. Each menu appears at its best hit. */
export function matchingGroups<Row extends SearchEntry>(rows: Row[], query: string) {
  const matches = rows
    .map((row) => ({ row, score: searchScore(query, row) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
  const groups = new Map<string, Row[]>()
  for (const { row } of matches) {
    const group = groups.get(row.group)
    if (group) group.push(row)
    else groups.set(row.group, [row])
  }
  return Array.from(groups, ([heading, rows]) => ({ heading, rows }))
}
