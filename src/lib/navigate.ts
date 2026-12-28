type NavigationGuard = (destination: URL, proceed: () => void) => void
let guard: NavigationGuard | undefined

/** A canvas with a local draft can ask before an in-app link disposes
 *  its editor. Only a document navigation gets the browser's own warning. */
export function guardNavigation(handler: NavigationGuard) {
  guard = handler
  return () => {
    if (guard === handler) guard = undefined
  }
}

/** Update the address and notify the same listeners as browser Back and Forward. */
export function navigate(path: string, { replace = false } = {}) {
  const proceed = () => {
    if (replace) history.replaceState(history.state, '', path)
    else history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }
  if (guard) guard(new URL(path, location.href), proceed)
  else proceed()
}
