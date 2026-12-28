import { create } from 'zustand'
import { framePageId } from '../../shared/pages'
import { readCanvasLayout, singleRightColumn } from '../hooks/use-mobile'
import type { StageInsets } from './viewFit'
import { useStore } from './store'

/** One visit, in the tab that just created the frame. Never infer a starter from
 * a user's HTML or name, or put editing instructions into the saved design. */
export const useFirstDesign = create<{ canvasId: string; frameId: string } | null>(() => null)

let stop: (() => void) | undefined

export function startFirstEdit(canvasId: string, frameId: string) {
  stop?.()
  useFirstDesign.setState({ canvasId, frameId }, true)
  stop = useStore.subscribe((state, previous) => {
    const room = state.canvas
    // Home hands off just before navigation. Wait for this room to arrive.
    if (!room && previous.canvas?.id !== canvasId) return
    const frame = room?.frames[0]
    if (
      room?.id !== canvasId ||
      room.frames.length !== 1 ||
      frame?.id !== frameId ||
      framePageId(room, frame) !== state.activePageId ||
      frame.locked ||
      frame.hidden ||
      state.selectedIds.length ||
      state.tool !== 'select' ||
      state.uiHidden ||
      state.prototypeMode ||
      state.following ||
      state.followedAgent
    ) {
      stop?.()
      stop = undefined
      useFirstDesign.setState(null, true)
    }
  })
}

// At tablet widths, leave room for Properties to open on the first pick.
// resetLayersOpen only affects this view and keeps the saved preference.
export function foldLayersForFirstEdit(canvasId: string) {
  return useFirstDesign.getState()?.canvasId === canvasId && readCanvasLayout() === 'wide' && singleRightColumn()
}

// Keep the offer clear of the bottom tool rail. Short landscape phones have
// much more room beside the artwork than below it.
export function firstEditBeside() {
  return readCanvasLayout() === 'phone' && window.innerWidth >= 560 && window.innerHeight <= 480
}

export function firstEditInsets(insets: StageInsets, frameId: string | undefined) {
  if (!frameId || useFirstDesign.getState()?.frameId !== frameId || readCanvasLayout() !== 'phone') return insets
  return firstEditBeside() ? { ...insets, right: insets.right + 184 } : { ...insets, bottom: insets.bottom + 48 }
}
