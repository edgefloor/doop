import { useLayoutEffect, useRef } from 'react'
import { useStore } from '../lib/store'
import { PrototypePlayer } from './PrototypePlayer'

/* Full-screen presentation over the editor: the prototype player, starting on
   the frame it was launched from, still connected to the room so edits
   streaming in render live. Esc closes (after any open overlay). */
export function PresentMode({ frameId, onClose }: { frameId: string; onClose: () => void }) {
  const origin = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!useStore.getState().prototypeMode) return
    const focused = document.activeElement
    origin.current = focused instanceof HTMLElement ? focused : null
    document.querySelector<HTMLElement>('[data-prototype-player]')?.focus({ preventScroll: true })
  }, [])

  function close() {
    const previous = origin.current
    const s = useStore.getState()
    const fromPanel = previous?.hasAttribute('data-test-prototype') && s.selectedElement?.frameId === frameId
    // A window narrowed during playback can now have room for only one panel.
    if (fromPanel && !previous?.isConnected && s.elementPanelOpen) s.openElementPanel()
    onClose()
    if (previous) {
      requestAnimationFrame(() => {
        const target = fromPanel ? document.querySelector<HTMLElement>('[data-test-prototype]') : previous
        target?.focus({ preventScroll: true })
      })
    }
  }

  return <PrototypePlayer key={frameId} startFrameId={frameId} onClose={close} />
}
