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
export function toolHistory<T>(
  limit: ToolHistoryLimit,
  compact = false,
  omitMedia?: (content: T) => T,
  onMediaTrim?: (event: { exchanges: number; imageBytes: number }) => void,
) {
  const sizes = new WeakMap<Message<T>, ToolHistoryLimit>()
  return (messages: Message<T>[], retired: string[], reason?: 'overflow' | 'pressure', live?: ReadonlySet<string>) => {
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
    if (omitMedia && images > limit.imageBytes) {
      let evicted = 0
      const previousImages = images
      for (const exchange of exchanges.slice(0, -1)) {
        const { index, size } = exchange
        // Evict in batches. Replacing the oldest image on every subsequent
        // screenshot invalidates the provider's cache prefix on every turn.
        if (images <= limit.imageBytes * 0.6) break
        const reply = messages[index + 1]!
        if (!size.imageBytes || reply.role !== 'user' || !Array.isArray(reply.content)) continue
        const next = {
          ...reply,
          content: reply.content.map((result) =>
            typeof result.content === 'string' || result.content === undefined
              ? result
              : { ...result, content: omitMedia(result.content as T) },
          ),
        }
        messages[index + 1] = next
        const updated = measure(messages[index]!, next)
        text += updated.textBytes - size.textBytes
        images += updated.imageBytes - size.imageBytes
        sizes.set(next, updated)
        if (updated.imageBytes < size.imageBytes) evicted++
        exchange.size = updated
      }
      if (evicted) onMediaTrim?.({ exchanges: evicted, imageBytes: previousImages - images })
      // The newest result must reach the model even when oversized.
      if (
        images === exchanges.at(-1)?.size.imageBytes &&
        images > limit.imageBytes &&
        !reason &&
        text <= limit.textBytes
      )
        return removed
    }
    if (!reason && text <= limit.textBytes && images <= limit.imageBytes) return removed
    // Leave room for several more turns after paying for a summary.
    const pressure = reason === 'pressure'
    const target = reason === 'overflow' ? 0 : compact ? 0.6 : 1
    const maxText = target * (pressure ? Math.min(text, limit.textBytes) : limit.textBytes)
    const maxImages = target * (pressure ? Math.min(images, limit.imageBytes) : limit.imageBytes)
    for (const { index, size } of exchanges.slice(0, -1)) {
      if (text <= maxText && images <= maxImages) break
      const result = messages[index + 1 - removed.length]
      if (
        live &&
        result?.role === 'user' &&
        Array.isArray(result.content) &&
        result.content.some((r) => live.has(r.tool_use_id))
      )
        continue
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
