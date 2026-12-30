import type { Message } from './loop.ts'

export interface ToolHistoryLimit {
  textBytes: number
  imageBytes: number
}

// Charge each exchange once. Avoid copying large base64 images into another
// string just to measure the surrounding text.
function measure<T>(call: Message<T>, reply: Message<T>) {
  let imageBytes = 0
  const json = JSON.stringify([call, reply], (_, value) => {
    if (value?.type === 'image' && value.source?.type === 'base64' && typeof value.source.data === 'string') {
      imageBytes += value.source.data.length
      return null
    }
    return value
  })
  return { textBytes: Buffer.byteLength(json), imageBytes }
}

/** Trim whole tool exchanges. Keep the latest even if it alone exceeds the
 * budget, and never reconstruct retained messages carrying provider state. */
export function toolHistory<T>(limit: ToolHistoryLimit, compact = false) {
  const sizes = new WeakMap<Message<T>, ToolHistoryLimit>()
  return (messages: Message<T>[], retired: string[], reason?: 'overflow' | 'pressure') => {
    const exchanges: { index: number; size: ToolHistoryLimit }[] = []
    let text = 0,
      images = 0
    for (let i = 1; i < messages.length; i++) {
      const reply = messages[i]!,
        call = messages[i - 1]!
      if (reply.role !== 'user' || typeof reply.content === 'string' || call.role !== 'assistant') continue
      const size = sizes.get(reply) ?? measure(call, reply)
      sizes.set(reply, size)
      exchanges.push({ index: i - 1, size })
      text += size.textBytes
      images += size.imageBytes
    }
    const removed: Message<T>[] = []
    if (!reason && text <= limit.textBytes && images <= limit.imageBytes) return removed
    // Leave room for several more turns after paying for a summary.
    const pressure = reason === 'pressure'
    const target = reason === 'overflow' ? 0 : compact ? 0.6 : 1
    const maxText = target * (pressure ? Math.min(text, limit.textBytes) : limit.textBytes)
    const maxImages = target * (pressure ? Math.min(images, limit.imageBytes) : limit.imageBytes)
    for (const { index, size } of exchanges.slice(0, -1)) {
      if (text <= maxText && images <= maxImages) break
      const start = index - removed.length
      const reply = messages[start + 1]!
      if (reply.role === 'user' && Array.isArray(reply.content))
        for (const result of reply.content) retired.push(result.tool_use_id)
      removed.push(...messages.splice(start, 2))
      text -= size.textBytes
      images -= size.imageBytes
    }
    return removed
  }
}
