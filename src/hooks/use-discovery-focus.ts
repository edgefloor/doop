import { useRef } from 'react'

/** Return Escape to the invoking field. A chosen command gets the keyboard
 *  after Radix releases its focus trap, including commands that open another field. */
export function useDiscoveryFocus() {
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLElement>(null)
  const afterCloseRef = useRef<() => void>(null)
  return {
    input,
    afterCloseRef,
    focusProps: {
      onOpenAutoFocus(event: Event) {
        event.preventDefault()
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
        input.current?.focus({ preventScroll: true })
      },
      onCloseAutoFocus(event: Event) {
        event.preventDefault()
        if (document.activeElement === document.body && opener.current?.isConnected)
          opener.current.focus({ preventScroll: true })
        afterCloseRef.current?.()
        afterCloseRef.current = null
      },
      onEscapeKeyDown(event: KeyboardEvent) {
        if (event.isComposing || event.keyCode === 229) event.preventDefault()
      },
    },
  }
}
