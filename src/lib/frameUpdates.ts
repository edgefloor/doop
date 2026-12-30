/** A burst of iframe posts can force WebKit to paint every changed document
 * before it processes input again. Give each background edit its own turn.
 * The effect cancels its pending turn when a newer revision replaces it. */
export class FrameUpdates {
  private pending = new Map<() => void, () => boolean>()
  private raf: number | undefined

  enqueue(post: () => void, selected: () => boolean) {
    this.pending.set(post, selected)
    if (this.raf === undefined) this.raf = requestAnimationFrame(this.flush)
    return () => {
      this.pending.delete(post)
      if (!this.pending.size) this.clear()
    }
  }

  private flush = () => {
    let next: (() => void) | undefined
    for (const [post, selected] of this.pending) {
      next ??= post
      if (selected()) {
        next = post
        break
      }
    }
    if (next) this.pending.delete(next)
    this.raf = this.pending.size ? requestAnimationFrame(this.flush) : undefined
    next?.()
  }

  clear() {
    this.pending.clear()
    if (this.raf !== undefined) cancelAnimationFrame(this.raf)
    this.raf = undefined
  }
}
