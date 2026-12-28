/* A pinch owns both fingers, including the last one until it lifts.
   Single-pointer tools read this without rendering on camera moves. */
export const gesture = { pinching: false }

/* A frame can let the stage pan and still handle a tap (Inspect on any
   pointer, Select on touch). Key by the press, never the reusable pointer id. */
export const frameTaps = new WeakMap<PointerEvent, () => void>()
