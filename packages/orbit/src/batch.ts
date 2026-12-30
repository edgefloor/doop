/** Execute a batch in priority order, but return results in the caller's
 * original order. Whenever the guard reports a reason for an operation, that
 * operation is represented by a skipped result instead of running
 * speculatively. */
export async function executeGuardedBatch<T, R>(
  items: readonly T[],
  options: {
    execute: (item: T) => Promise<R>
    blocked: (item: T) => string | undefined
    skipped: (item: T, reason: string) => R
    priority?: (item: T) => number
    parallelRead?: (item: T) => boolean
  },
): Promise<R[]> {
  const order = items.map((item, index) => ({ item, index }))
  const priority = options.priority
  if (priority) {
    order.sort((a, b) => priority(b.item) - priority(a.item) || a.index - b.index)
  }

  const results = Array.from<R>({ length: items.length })
  const run = async ({ item, index }: (typeof order)[number]) => {
    const reason = options.blocked(item)
    results[index] = reason ? options.skipped(item, reason) : await options.execute(item)
  }
  // Drain a small group before the next write, even if a sibling fails.
  const read = options.parallelRead
  for (let i = 0; i < order.length;) {
    if (!read?.(order[i]!.item)) {
      await run(order[i++]!)
      continue
    }
    const start = i++
    while (i < order.length && i - start < 3 && read(order[i]!.item)) i++
    const settled = await Promise.allSettled(order.slice(start, i).map(run))
    const failure = settled.find((item) => item.status === 'rejected')
    if (failure) throw failure.reason
  }
  return results
}

// A writer waits for the current readers. Later reads cannot jump ahead of
// it. A yielded program and the next response share the host admission gate.
export class ToolGate {
  private barrier = Promise.resolve()
  private readers: Promise<void>[] = []

  run<T>(parallel: boolean, work: () => Promise<T>): Promise<T> {
    if (!parallel || this.readers.length >= 3) {
      this.barrier = Promise.all([this.barrier, ...this.readers]).then(() => {})
      this.readers = []
    }
    const result = this.barrier.then(work)
    const settled = result.then(
      () => {},
      () => {},
    )
    if (parallel) this.readers.push(settled)
    else this.barrier = settled
    return result
  }
}
