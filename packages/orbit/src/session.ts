import { runAgent, type AgentOptions, type History } from './loop.ts'

/** One private thread. The host chooses its identity and durable storage. */
export interface SessionStore {
  load(): Promise<string | undefined>
  save(snapshot: string): Promise<void>
}

export interface Exchange {
  prompt: string
  reply: string
}

export interface SessionOptions<T> extends Omit<AgentOptions<T>, 'history'> {
  /** A private in-flight checkpoint, separate from the public transcript. */
  resume?: History<T>
  /** Alternate prompt when a restored or seeded transcript supplies the context. */
  promptWithHistory?: string
  session?: {
    store: SessionStore
    /** The user's words, without the host's private context or attachments. */
    prompt: string
    /** Import a pre-session conversation once, only when no snapshot exists. */
    seed?(): Promise<Exchange[]>
  }
}

// A shared application can retain only approved public exchanges. Never persist
// injected prompts, tool payloads, scratch space or unaccepted work in this mode.
function transcript<T>(exchanges: Exchange[]): History<T> {
  const messages: History<T>['messages'] = []
  for (const { prompt, reply } of exchanges) {
    messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: [{ type: 'text', text: reply }] })
  }
  return { messages }
}

function restore(snapshot: string): { exchanges: Exchange[]; cacheKey?: string; earlier?: string } {
  const data = JSON.parse(snapshot)
  if (
    data?.version !== 1 ||
    !Array.isArray(data.exchanges) ||
    !data.exchanges.every((e: Exchange) => typeof e?.prompt === 'string' && typeof e.reply === 'string')
  )
    throw new Error('Invalid Orbit session')
  return {
    exchanges: data.exchanges,
    cacheKey: data.cacheKey,
    earlier: typeof data.earlier === 'string' ? data.earlier.slice(-8000) : undefined,
  }
}

// Keep short corrections regardless of turn count. Under pressure keep the
// original request and the newest whole exchanges, including the latest reply.
const THREAD_BYTES = 64 * 1024
function recent(exchanges: Exchange[]) {
  if (exchanges.length <= 2) return exchanges
  const size = ({ prompt, reply }: Exchange) => Buffer.byteLength(prompt) + Buffer.byteLength(reply) + 32
  let start = exchanges.length - 1
  let bytes = size(exchanges[0]!) + size(exchanges[start]!)
  while (start > 1) {
    bytes += size(exchanges[start - 1]!)
    if (bytes > THREAD_BYTES) break
    start--
  }
  return start === 1 ? exchanges : [exchanges[0]!, ...exchanges.slice(start)]
}

// Keep short user corrections from older accepted exchanges. This record
// may enter a public session, so derive it exclusively from published text.
function archive(previous: string | undefined, all: Exchange[], kept: Exchange[]) {
  const dropped = all.slice(1, 1 + all.length - kept.length)
  return [previous, ...dropped.map((e) => JSON.stringify([e.prompt.slice(0, 800), e.reply.slice(0, 250)]))]
    .filter(Boolean)
    .join('\n')
    .slice(-8000)
}

/** Share only accepted public exchanges with hosts that run their own tool loop. */
export async function openTranscript(session: SessionOptions<string>['session'], compact = true) {
  const snapshot = await session?.store.load()
  const saved = snapshot === undefined ? undefined : restore(snapshot)
  const all = saved?.exchanges ?? (await session?.seed?.()) ?? []
  // Legacy stores may carry attachments and host metadata alongside a reply.
  const exchanges = recent(all).map(({ prompt, reply }) => ({ prompt, reply }))
  const earlier = compact ? archive(saved?.earlier, all, exchanges) : undefined
  return {
    exchanges,
    earlier,
    cacheKey: saved?.cacheKey,
    async commit(reply: string, cacheKey?: string) {
      if (!session) return
      const accepted = [...exchanges, { prompt: session.prompt, reply }]
      const next = recent(accepted)
      const record = compact && archive(earlier, accepted, next)
      await session.store.save(
        JSON.stringify({
          version: 1,
          cacheKey,
          exchanges: next,
          ...(record && { earlier: record }),
        }),
      )
    },
  }
}

/** Run a turn sequence and let the host accept the final answer after verification. */
export async function runSession<T = string>({ session, promptWithHistory, resume, ...options }: SessionOptions<T>) {
  const thread = await openTranscript(session, !!options.compact)
  const { exchanges, earlier } = thread
  const prompt = exchanges.length ? (promptWithHistory ?? options.prompt) : options.prompt
  const result = await runAgent({
    ...options,
    prompt: resume ? undefined : prompt,
    history: resume ?? { ...transcript<T>(exchanges), cacheKey: thread.cacheKey, summary: earlier },
  })
  return {
    ...result,
    async commit(reply: string) {
      if (!options.signal?.aborted && result.stop === 'complete') await thread.commit(reply, result.history.cacheKey)
    },
  }
}
