import { useEffect } from 'react'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { isControlTarget, isHandledKey, isMenuTarget, isModalTarget, isTypingTarget, pressedKey } from '../lib/keys'
import { enterSelection, exitSelection, selectSibling } from '../lib/selectionKeys'
import { dispatchActionKey, isCanvasChord } from '../lib/actions/registry'
import { deleteSelection, nudgeSelection } from '../lib/layerEdits'
import { frameNudges } from '../lib/frameNudges'
import { requestFrame } from '../lib/frameBridge'
import { beginMutation } from '../lib/editorMutation'

const ARROW_NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

export function useCanvasKeyboard(presenting: boolean) {
  /* the canvas's keyboard: every chord in the action registry (the ⌘K
     palette's commands), then the keys with rules of their own — ⌫, the
     selection walk on ↩ and Tab, the arrow nudge and Esc (copy, cut and
     paste are handled by useCanvasClipboard) */
  useEffect(() => {
    const frames = frameNudges()
    let layerFrame: string | undefined
    let settling: Promise<unknown> | undefined
    function flush() {
      frames.flush()
      if (!layerFrame) return
      const pending = requestFrame(layerFrame, 'tondo:settle', {})
      layerFrame = undefined
      settling = pending
      void pending.then(() => {
        if (settling === pending) settling = undefined
      })
    }

    // Delete rewrites the stored HTML. Read it after the iframe has sent
    // its move, or the late save would put the deleted layer back.
    function remove() {
      const { selectedElement, selectedElements } = useStore.getState()
      if (!settling || !selectedElement) return deleteSelection()
      const mutation = beginMutation()
      void mutation.track(
        settling.then((reply) => {
          const s = useStore.getState()
          if (!reply || !mutation.current() || !canEditOpenCanvas(s)) return
          if (s.selectedElement === selectedElement && s.selectedElements === selectedElements) deleteSelection()
        }),
      )
    }

    function onKey(e: KeyboardEvent) {
      if (isHandledKey(e)) return
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey
      const nudge = ARROW_NUDGE[e.key]
      if (e.key !== 'Shift' && (!nudge || !bare)) flush()
      const typing = isTypingTarget(e.target)
      /* an open menu has the keyboard, as in Figma: a letter is its
         typeahead and no shortcut runs. The canvas's own chords are still
         kept from the browser, and Backspace, "back" to some engines (below) */
      if (isMenuTarget(e.target) || isModalTarget(e.target)) {
        if (!typing && (e.key === 'Backspace' || isCanvasChord(e))) e.preventDefault()
        return
      }
      if (dispatchActionKey(e, typing)) return
      if (typing) return
      /* a held ⌘X cuts once: the auto-repeat would cut the frame left
         selected around a cut element next, as a held ⌫ would */
      if ((e.metaKey || e.ctrlKey) && e.repeat && pressedKey(e) === 'x') {
        e.preventDefault()
        return
      }
      /* a picked element (from the canvas or the layers tree) is what ⌫
         removes — the frame it lives in only goes when nothing inside it is
         selected. Auto-repeat is ignored: a held key must not take the
         element and then, on the next repeat, the frame under it. The key is
         always claimed, deleted something or not: an unhandled Backspace is
         "back" to some engines (WebKitGTK, the Linux desktop app), and a
         canvas must never leave the page for it. */
      const canEdit = canEditOpenCanvas(useStore.getState())
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        // An unavailable ⌘⌫ (Ungroup) must never fall through to Delete.
        if (bare && canEdit && !e.repeat) remove()
      }
      /* Figma's walk of the selection: ↩ into it, ⇧↩ out to the parent, Tab
         and ⇧Tab along the siblings. Only the bare keys, and only when no
         control (a button, a menu, the Layers tree) has the keyboard — there
         ↩ presses and Tab moves focus, as they must. An unhandled key is left
         alone, so Tab still walks the chrome when nothing is selected. */
      if (bare && !presenting && (e.key === 'Enter' || e.key === 'Tab') && !isControlTarget(e.target)) {
        const moved =
          e.key === 'Enter' ? (e.shiftKey ? exitSelection() : enterSelection()) : selectSibling(e.shiftKey ? -1 : 1)
        if (moved) {
          e.preventDefault()
          return
        }
      }
      if (canEdit && bare && !presenting && nudge && !isControlTarget(e.target)) {
        const step = e.shiftKey ? 10 : 1
        const dx = nudge[0] * step
        const dy = nudge[1] * step
        if (nudgeSelection(dx, dy)) {
          layerFrame = useStore.getState().selectedElement?.frameId
          e.preventDefault()
        } else if (frames.move(dx, dy)) e.preventDefault()
        return
      }
      if (e.key === 'Escape') {
        useStore.getState().select(null)
        useStore.getState().setFollowing(null)
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', flush, true)
    window.addEventListener('blur', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', flush, true)
      window.removeEventListener('blur', flush)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [presenting])
}
