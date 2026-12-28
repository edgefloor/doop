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

function restore(snapshot: string): { exchanges: Exchange[]; cacheKey?: string } {
  const data = JSON.parse(snapshot)
  if (
    data?.version !== 1 ||
    !Array.isArray(data.exchanges) ||
    !data.exchanges.every((e: Exchange) => typeof e?.prompt === 'string' && typeof e.reply === 'string')
  )
    throw new Error('Invalid Orbit session')
  return { exchanges: data.exchanges, cacheKey: data.cacheKey }
}

function recent(exchanges: Exchange[]) {
  return exchanges.length > 5 ? [exchanges[0]!, ...exchanges.slice(-4)] : exchanges
}

/** Run a turn sequence and let the host accept the final answer after verification. */
export async function runSession<T = string>({ session, promptWithHistory, ...options }: SessionOptions<T>) {
  const snapshot = await session?.store.load()
  const saved = snapshot === undefined ? undefined : restore(snapshot)
  const exchanges = recent(saved?.exchanges ?? (await session?.seed?.()) ?? [])
  const prompt = exchanges.length ? (promptWithHistory ?? options.prompt) : options.prompt
  const result = await runAgent({
    ...options,
    prompt,
    history: { ...transcript<T>(exchanges), cacheKey: saved?.cacheKey },
  })
  return {
    ...result,
    async commit(reply: string) {
      if (!session || options.signal?.aborted || result.stop === 'refusal' || result.stop === 'aborted') return
      // Imported exchanges may carry extra host fields. Keep only the public text.
      const next = recent([...exchanges, { prompt: session.prompt, reply }]).map(({ prompt, reply }) => ({
        prompt,
        reply,
      }))
      await session.store.save(JSON.stringify({ version: 1, cacheKey: result.history.cacheKey, exchanges: next }))
    },
  }
}
