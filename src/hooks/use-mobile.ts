import { useEffect, useSyncExternalStore } from 'react'

/* `max-md:` in JS, written as Tailwind writes it from --breakpoint-md in
   styles.css: below this the dashboard hides its sidebar, and the canvas leaves
   its wide layout. Change both together, and keep the rem and the `<`: a px or
   `max-width` query parts from `md:` at the boundary, or for anyone with a
   larger browser font size. */
export const MOBILE_QUERY = '(width < 56.3125rem)'

/* `phone:` in styles.css, word for word: change the two together. */
const PHONE_QUERY = '(width < 40rem), (width < 56.3125rem) and (pointer: coarse)'

/** How the canvas lays itself out:
 *  - phone: under 640px, or up to 900px on a touch screen
 *  - narrow: a desktop window up to 900px, as in a split pane
 *  - wide: past the `md:` boundary, on a touch screen too */
export type CanvasLayout = 'phone' | 'narrow' | 'wide'

/** The canvas layout for the window as it is now (`wide` outside a browser). */
export function readCanvasLayout(): CanvasLayout {
  try {
    if (window.matchMedia(PHONE_QUERY).matches) return 'phone'
    return window.matchMedia(MOBILE_QUERY).matches ? 'narrow' : 'wide'
  } catch {
    return 'wide'
  }
}

/** Keep an editing area between Layers and the right-hand controls. Below
 *  1180px at the default font size, Agents and Properties share a column. */
export function singleRightColumn() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(width < 73.75rem)').matches
}

/** Calls back when the layout may have changed; returns the unsubscribe. */
export function subscribeCanvasLayout(onChange: () => void): () => void {
  const queries = [PHONE_QUERY, MOBILE_QUERY].map((query) => window.matchMedia(query))
  for (const query of queries) query.addEventListener('change', onChange)
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange)
  }
}

/** The canvas layout, kept current as the window or the pointer changes. */
export function useCanvasLayout(): CanvasLayout {
  return useSyncExternalStore(subscribeCanvasLayout, readCanvasLayout, () => 'wide')
}

/** A tap should reveal the composer without summoning the software keyboard.
 * Keyboard and assistive activation have no click count. */
export function focusComposerOnClick(event: { detail: number }) {
  return event.detail === 0 || !window.matchMedia('(pointer: coarse)').matches
}

/** Safari can shrink and pan the visual viewport for the keyboard while the
 * layout viewport and dvh stay unchanged. Fixed sheets live in the latter.
 * Leave pinch zoom to the browser, without reflowing the application. */
export function useKeyboardViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const style = document.documentElement.style
    function reset() {
      style.removeProperty('--app-height')
      style.removeProperty('--viewport-top')
      style.removeProperty('--keyboard-inset')
    }
    const update = () => {
      // Safari can keep reporting the keyboard height after Done, or skip
      // the last resize entirely. Never retain a keyboard inset after blur.
      const field = document.activeElement
      if (!(field instanceof HTMLElement && (field.matches('input, textarea, select') || field.isContentEditable))) {
        reset()
        return
      }
      if (Math.abs(viewport.scale - 1) > 0.01) return
      const covered = window.innerHeight - viewport.height
      if (covered < 1) return reset()
      const top = Math.max(0, Math.min(covered, viewport.offsetTop))
      style.setProperty('--app-height', viewport.height + 'px')
      style.setProperty('--viewport-top', top + 'px')
      style.setProperty('--keyboard-inset', covered - top + 'px')
    }
    update()
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', reset)
    window.addEventListener('pageshow', update)
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', reset)
      window.removeEventListener('pageshow', update)
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      reset()
    }
  }, [])
}
