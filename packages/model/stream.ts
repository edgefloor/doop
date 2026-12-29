export type StopReason = 'continue' | 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal'

/** A model response was cut off before its terminal event. */
export class ModelStreamInterruptedError extends Error {}
