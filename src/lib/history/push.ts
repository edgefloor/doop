import { editorSession } from '../editorSession'
import type { Entry } from './entries'

const MAX = 100

// Only history controls subscribe. Edits and navigation keep the session's
// original stacks, without publishing them on every canvas store update.
const listeners = new Set<() => void>()

export function subscribeHistory(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function historyChanged() {
  for (const listener of listeners) listener()
}

export function push(entry: Entry) {
  const { undo, redo } = editorSession().history
  undo.push(entry)
  if (undo.length > MAX) undo.shift()
  redo.length = 0
  historyChanged()
}
