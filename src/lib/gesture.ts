/* A pinch owns both fingers, including the last one until it lifts.
   Single-pointer tools read this without rendering on camera moves. */
export const gesture = { pinching: false }

/* A frame can let a press bubble to the stage for panning and still
   handle a tap. Key by the actual press, never the reusable pointer id. */
export const touchTaps = new WeakMap<PointerEvent, () => void>()
