import { create } from 'zustand'

/** A temporary destination preview. Moving through the inspector's choices
 * never changes the selection, moves the camera or writes to the design. */
export const usePrototypeFocus = create<{
  frameId: string
  selector: string
  index: number
  targetId: string
} | null>(() => null)
