import { useCallback, useMemo, useSyncExternalStore } from 'react'

/** Only IDs are stored. The rail joins these to the current account's accessible canvases. */
const localChanges = new EventTarget()
const unsaved = new Map<string, string>()

function read(key: string) {
  try {
    return unsaved.get(key) ?? localStorage.getItem(key) ?? '[]'
  } catch {
    return unsaved.get(key) ?? '[]'
  }
}

function parse(raw: string): string[] {
  try {
    const ids: unknown = JSON.parse(raw)
    if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === 'string')
  } catch {
    // An invalid preference should never prevent the workspace from opening.
  }
  return []
}

function useCanvasIds(key: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      function refresh(event: StorageEvent) {
        if (event.key && event.key !== key) return
        unsaved.delete(key)
        notify()
      }
      window.addEventListener('storage', refresh)
      localChanges.addEventListener(key, notify)
      return () => {
        window.removeEventListener('storage', refresh)
        localChanges.removeEventListener(key, notify)
      }
    },
    [key],
  )
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => '[]',
  )
  const ids = useMemo(() => new Set(parse(raw)), [raw])

  function set(id: string, included: boolean) {
    const next = new Set(parse(read(key)))
    if (included) next.add(id)
    else next.delete(id)
    return write(key, [...next])
  }
  return { ids, set }
}

/** Personal dashboard preferences only. Moving to Trash does not change sharing or delete content. */
export function useCanvasPreferences(userId: string | undefined) {
  const account = userId ?? 'local'
  const { ids: pins, set: setPinned } = useCanvasIds('tondo.pins.' + account)
  const { ids: trash, set: setTrashed } = useCanvasIds('tondo.trash.' + account)
  return { pins, setPinned, trash, setTrashed }
}

function write(key: string, ids: string[]) {
  const value = JSON.stringify(ids)
  try {
    localStorage.setItem(key, value)
    unsaved.delete(key)
  } catch {
    unsaved.set(key, value)
  }
  localChanges.dispatchEvent(new Event(key))
  return !unsaved.has(key)
}

/** Only IDs, newest first. Always intersect with a fresh listing before displaying. */
export function rememberOpenedCanvas(userId: string, canvasId: string) {
  const key = 'tondo.recent.' + userId
  const previous = parse(read(key))
  if (previous[0] !== canvasId) write(key, [canvasId, ...previous.filter((id) => id !== canvasId).slice(0, 31)])
}

export function useRecentCanvasIds(userId: string) {
  return useCanvasIds('tondo.recent.' + userId).ids
}
