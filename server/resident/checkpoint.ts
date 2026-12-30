import { RecoveryError } from '../orbit/recovery.ts'
import type Anthropic from '@anthropic-ai/sdk'
import type { History } from '../../packages/orbit/index.ts'
import { store } from '../store.ts'
import type { RunState } from './runState.ts'

export type Transcript = History<Anthropic.ToolResultBlockParam['content']>

// Persist only the parts of a run that affect subsequent decisions and checks.
// Never serialize live signals, provider reasoning, screenshots or telemetry.
function progress(state: RunState) {
  return {
    frames: [...state.mutatedFrames].map((id) => ({ id, version: store.getFrame(id)?.updatedAt })),
    sources: [...state.sourceFrames],
    discovered: [...(state.discovered ?? [])],
    checks: [...state.verificationFrames],
    components: [...state.componentChecks].map(([id, c]) => ({ id, name: c.name, frames: [...c.frameIds] })),
    drafts: [...state.rewriteDrafts],
    streams: [...state.streams],
    failed: [...state.failedFrameWrites],
    properties: [...state.propertyWrites],
    blocked: [...state.blockedWebsites],
    assets: [...state.importedImages],
    counts: {
      frameWrites: state.frameWrites,
      tokenWrites: state.tokenWrites,
      arrangeWrites: state.arrangeWrites,
      imagesGenerated: state.imagesGenerated,
      componentWrites: state.componentWrites,
    },
    noChange: state.noChange,
  }
}

export function checkpoint(
  scope: string,
  history: Transcript,
  state: RunState,
  consumed: number,
  turns: number,
  workspaceUsed: boolean,
) {
  const messages = history.messages.flatMap((message): Transcript['messages'] => {
    if (message.role === 'assistant') {
      const content = message.content.filter((b) => b.type !== 'thinking')
      return content.length ? [{ ...message, content }] : []
    }
    if (typeof message.content === 'string') return [message]
    return [
      {
        ...message,
        content: message.content.map((result) => ({
          ...result,
          content: Array.isArray(result.content)
            ? result.content.map((b) =>
                b.type === 'text'
                  ? b
                  : { type: 'text' as const, text: '[Media omitted on restart. Inspect again if needed.]' },
              )
            : result.content,
        })),
      },
    ]
  })
  return {
    version: 1,
    workspaceUsed,
    scope,
    history: { ...history, messages },
    state: progress(state),
    consumed,
    turns,
  }
}

export function restoreCheckpoint(raw: string, scope: string, state: RunState, phase: string | null) {
  const saved = JSON.parse(raw) as ReturnType<typeof checkpoint> & { pending?: { name: string; id: string }[] }
  if (saved.version !== 1 || saved.scope !== scope) throw new RecoveryError()
  const s = saved.state
  Object.assign(state, s.counts)
  state.noChange = s.noChange
  state.discovered = new Set(s.discovered)
  state.sourceFrames = new Set(s.sources)
  state.verificationFrames = new Set(s.checks)
  state.failedFrameWrites = new Set(s.failed)
  state.propertyWrites = new Set(s.properties)
  state.streams = new Map(s.streams)
  state.rewriteDrafts = new Map(s.drafts)
  state.blockedWebsites = new Map(s.blocked)
  state.importedImages = new Set(s.assets)
  const changed: string[] = []
  for (const { id, version } of s.frames) {
    const frame = store.getFrame(id)
    if (frame && frame.updatedAt === version) state.mutatedFrames.add(id)
    else changed.push(id)
  }
  for (const c of s.components)
    state.componentChecks.set(c.id, { name: c.name, frameIds: new Set(c.frames), verified: false })
  state.verifiedFrames.clear()
  if (saved.pending?.length) {
    const recorded = new Set(
      saved.history.messages.flatMap((m) =>
        m.role === 'assistant' ? m.content.flatMap((b) => (b.type === 'tool_use' ? [b.id] : [])) : [],
      ),
    )
    for (const call of saved.pending) if (!recorded.has(call.id)) (saved.history.retiredCallIds ??= []).push(call.id)
  }
  saved.history.messages.push({
    role: 'user',
    content: [
      'Resuming interrupted work. Previous effects still apply. Inspect current state before continuing. Processes and tabs are gone. Verify saved frames and components again.',
      changed.length ? 'Changed or missing since checkpoint: ' + changed.join(', ') : '',
      phase === 'process'
        ? 'A command had no collected result. Inspect the workspace logs and check its effects before continuing. Never relaunch it automatically.'
        : '',
      phase === 'executing'
        ? 'The last batch was interrupted. Its outcome is unknown. Reconcile existing results first. Never repeat an uncertain command, paid operation or edit. Ask if the outcome cannot be established. Operations with a returned result may still need verification. Operations without an outcome are uncertain. Pending operations: ' +
          JSON.stringify(saved.pending ?? [])
        : '',
    ]
      .filter(Boolean)
      .join(' '),
  })
  return saved
}
