type NavigationGuard = (destination: URL, proceed: () => void) => void
let guard: { check: NavigationGuard; accept: (event: PopStateEvent) => boolean } | undefined
const linkEvents = new WeakSet<PopStateEvent>()

/* A key identifies the exact entry even when two visits share a URL. Older
   webviews without the Navigation API get a position on each in-app push,
   with the document's initial entry at zero. */
type Entry = string | number
function historyIndex(): number {
  const index: unknown = history.state?.tondoIndex
  return typeof index === 'number' ? index : 0
}

function currentEntry(): Entry {
  return window.navigation?.currentEntry?.key ?? historyIndex()
}

/** A canvas with a local draft can ask before links or history traversal
 *  dispose its editor. Document navigation gets the browser's own warning. */
export function guardNavigation(handler: NavigationGuard) {
  let current = currentEntry()
  let restoring = false
  let approved: Entry | undefined

  function traverse(entry: Entry) {
    if (typeof entry === 'string') {
      // A superseded replay must not approve a later Back to the same entry.
      void window.navigation.traverseTo(entry).finished?.catch(() => {
        if (approved === entry) approved = undefined
      })
    } else {
      const delta = entry - historyIndex()
      if (delta) history.go(delta)
    }
  }

  function accept(event: PopStateEvent) {
    const target = currentEntry()
    if (restoring && target === current) {
      restoring = false
      // The user may already have confirmed while the browser was returning.
      if (approved !== undefined) traverse(approved)
      return false
    }

    if (!linkEvents.has(event) && target !== approved) {
      approved = undefined
      let checking = true
      handler(new URL(location.href), () => {
        if (guard?.accept !== accept) return
        approved = target
        if (!checking && !restoring) traverse(target)
      })
      checking = false
      if (approved !== target) {
        // popstate is too late to cancel. Hide both hops from the router and
        // page listeners, and return without replacing or pruning any entry.
        restoring = true
        traverse(current)
        return false
      }
    }
    approved = undefined
    restoring = false
    current = target
    return true
  }

  guard = { check: handler, accept }
  return () => {
    if (guard?.accept === accept) guard = undefined
  }
}

/** Check inside the router listener. On a window popstate Chromium can
 *  run an older listener before a capture listener installed by the canvas. */
export function listenForNavigation(update: () => void) {
  function onPop(event: PopStateEvent) {
    if (guard && !guard.accept(event)) event.stopImmediatePropagation()
    else update()
  }
  window.addEventListener('popstate', onPop)
  return () => window.removeEventListener('popstate', onPop)
}

/** Update the address and notify the same listeners as browser Back and Forward. */
export function navigate(path: string, { replace = false } = {}) {
  const proceed = () => {
    if (replace) history.replaceState(history.state, '', path)
    else {
      const current = currentEntry()
      history.pushState(typeof current === 'number' ? { tondoIndex: current + 1 } : null, '', path)
    }
    const event = new PopStateEvent('popstate')
    linkEvents.add(event)
    window.dispatchEvent(event)
  }
  if (guard) guard.check(new URL(path, location.href), proceed)
  else proceed()
}
