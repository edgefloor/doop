import { replayFor } from '../orbit/replay.ts'
import { pendingRecovery, RecoveryError, WorkspaceLost } from '../orbit/recovery.ts'
import { isInterruptedModelTurn } from '../../packages/model/stream.ts'
import { loadOrbit } from '../orbitRuntime.ts'
import { env } from '../env.ts'
import { scopeTargets } from '../../shared/cardScope.ts'
import { isAgentsTask } from '../../shared/agentIdentity.ts'
import { store } from '../store.ts'
import type { AgentModel, AgentTurnRequest } from '../agentModel.ts'
import { REDESIGN_RE } from './prompts.ts'
import { prototypeEvidence, type RunState, websiteOf, uncheckedChanges, stillToCheckOn } from './runState.ts'
import { LARGE_FRAME_HINT } from './frameHtml.ts'
import { agentTouch } from '../actions/effects.ts'
import { draftProgress, reportProgress, reportCell } from './progress.ts'
import { runOnHost } from '../orbit/hostAccess.ts'
import type { WorkspaceTools } from './workspace.ts'
import type { Thread } from './thread.ts'
import { openRun } from './liveRun.ts'
import { compact } from './compact.ts'
import { PARALLEL_READS } from './toolReads.ts'
import { conversation } from './conversation.ts'
import { createHash } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import { IMAGE_BUDGET, toolRegistry } from './toolRegistry.ts'
import type { Actor, AgentTask, TaskFeedback } from '../../shared/types.ts'
import * as actions from '../actions.ts'

/* A run on the person's own connection has no turn limit: a cap of 60 stopped
   runs that had written up to 34 frames mid-work. What stops one that never
   ends is time, the same 30 minutes the desktop relay gives a run
   (localAgentRuns.ts). */
const RUN_TIME_LIMIT_MS = 30 * 60_000
/* A run on Tondo's own key keeps a turn backstop, so no runaway is billed to
   us: a model that calls one tool per turn (ChatGPT's) spends a dozen turns
   reading the canvas and searching before it writes anything. At 24, ordinary
   runs finished at 20-23 and verified work was failed. */
const SERVER_MAX_TURNS = 60
/* Leave additional headroom for redesigns that involve a large reference. */
const SERVER_MAX_REDESIGN_TURNS = 80
/* an API run that would finish with something unchecked is reminded in a turn of its own,
   again after a fix-up that changed another frame or the same one, but only a few times:
   one that cannot or will not look is failed, not looped */
const MAX_CHECK_REMINDERS = 3

/** What the agent's panel entry currently says, or '' when nothing is open. */
async function currentStatus(canvasId: string, actor: Actor): Promise<string> {
  return (await actions.tasks(canvasId)).find((t) => isAgentsTask(t, actor) && !t.endedAt && !t.queuedBy)?.status ?? ''
}

export interface OrbitTask {
  target: AgentModel
  canvasId: string
  actor: Actor
  cards: AgentTask[]
  tasks: AgentTask[]
  claimed: TaskFeedback[]
  commentCount: number
  workText: string
  system: AgentTurnRequest['system']
  runTools: Anthropic.Tool[]
  kickoff: string
  kickoffWithHistory?: string
  runState: RunState
  allowed(): Promise<boolean>
  canceled(): boolean
  abort: AbortController
  missingWork(): boolean
  connectionErrors: WeakSet<object>
  execute(
    block: Anthropic.ToolUseBlockParam,
    notify?: (note: string) => void,
    signal?: AbortSignal,
  ): Promise<Anthropic.ToolResultBlockParam>
}

/** Keyed API providers can reuse the common tools and instructions across
 * cards. Subscription and sticky-session routes need the individual thread ID. */
function cacheGroup({ canvasId, target, runState, actor }: OrbitTask) {
  if (!runState.requesterId || !['azure', 'openai-key', 'mistral', 'mistral-key'].includes(target.provider)) return
  const scope = [store.getCanvas(canvasId)?.workspaceId, canvasId, runState.requesterId, actor.name, target.provider]
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex')
}

export async function runOrbitTask(task: OrbitTask) {
  const user = task.runState.requesterId
  const thread = task.runState.automated
    ? undefined
    : {
        canvasId: task.canvasId,
        cards: task.cards,
        claimed: task.claimed,
        tasks: task.tasks,
        commentCount: task.commentCount,
        requesterId: user,
        agent: task.actor.name,
        provider: task.target.provider,
      }
  const live = thread && (await openRun(thread, task))
  const work = task.cards[0] ?? task.claimed[0]
  if (!live && work && pendingRecovery.has(work)) throw new RecoveryError()
  try {
    const root = live?.hostRoot
    if (!root || !user) return await driveSession(task, thread, undefined, live)
    const result = await runOnHost(task.abort, async () => {
      const { workspaceTools } = await import('./workspace.ts')
      const workspace = workspaceTools(task, user, root)
      try {
        if (live.saved?.workspaceUsed) await workspace.checkExisting()
        return await driveSession(task, thread, workspace, live)
      } finally {
        await workspace.close()
      }
    })
    if (task.abort.signal.reason instanceof WorkspaceLost) throw task.abort.signal.reason
    return result
  } catch (error) {
    if (task.abort.signal.reason instanceof WorkspaceLost) {
      task.runState.trace?.record('workspace-lost')
      live?.preserveForRetry()
      throw task.abort.signal.reason
    }
    if (error instanceof (await loadOrbit()).CellHostError) {
      const saved = live?.preserveForRetry()
      throw new RecoveryError(
        saved
          ? 'The script host closed. Retry to reconcile saved work before continuing.'
          : 'The script host closed. Inspect the canvas before retrying.',
      )
    }
    if (error instanceof Error && task.connectionErrors.has(error) && isInterruptedModelTurn(error)) {
      const saved = live?.preserveForRetry()
      console.warn(`[resident] model connection lost canvas=${task.canvasId} checkpoint=${!!saved}`)
      throw new RecoveryError(
        'The model connection broke before the response finished. ' +
          (saved ? 'Retry to continue from the last saved step.' : 'Check the canvas before retrying.'),
      )
    }
    throw error
  } finally {
    await live?.close()
  }
}

async function driveSession(
  task: OrbitTask,
  thread: Thread | undefined,
  workspace: WorkspaceTools | undefined,
  live: Awaited<ReturnType<typeof openRun>>,
) {
  const group = cacheGroup(task)
  const { runSession } = await loadOrbit()
  const {
    target,
    canvasId,
    actor,
    cards,
    workText,
    system,
    kickoff,
    runState,
    allowed,
    canceled,
    abort,
    missingWork,
    connectionErrors,
  } = task
  let mutationNudgeSent = false
  let playbackReminder = false
  let checkReminders = 0
  let outputLimitNudgeSent = false
  const noVisionBlock = runState.vision
    ? []
    : [
        {
          text: 'Note: your model cannot view images. screenshot_frame returns a text confirmation, not pixels, and image search results describe rather than show. Verify layout by re-reading get_frame_html and checking inspect_frame instead.',
        },
      ]
  /* no turn limit on the person's own connection; a server-tier run is
         paid by Orbit and keeps the turn backstop. Both stop at the time limit. */
  const maxTurns = target.userId ? Infinity : REDESIGN_RE.test(workText) ? SERVER_MAX_REDESIGN_TURNS : SERVER_MAX_TURNS
  const deadline = Date.now() + RUN_TIME_LIMIT_MS
  /* the model call's own failures, the only errors a card may quote as the
         connection's words; anything else in the run is ours */
  const runModel = async (request: AgentTurnRequest) => {
    if (!(await allowed())) throw new Error('Organization access required')
    return target.run(request).catch((err: unknown) => {
      if (err && typeof err === 'object') connectionErrors.add(err)
      throw err
    })
  }
  let interruptedStatus: string | undefined
  let importFailure: string | undefined
  if (live?.saved) actions.narrateAgent(canvasId, actor, 'Resuming saved work…')
  // Resolve once per attempt, including recovery. A profile describes the
  // model, never the caller's authority to use host or provider tools.
  const capabilities = await target
    .capabilities?.(AbortSignal.any([abort.signal, AbortSignal.timeout(2500)]))
    .catch(() => undefined)
  const modelInstructions = capabilities?.modelInstructions
  if (target.capabilities) {
    // Distinguish changed profiles from a failed lookup without logging the prompt.
    const profile = modelInstructions
      ? createHash('sha256').update(modelInstructions).digest('hex').slice(0, 12)
      : capabilities
        ? 'none'
        : 'unavailable'
    console.log(`[resident] profile canvas=${canvasId} provider=${target.provider} modelInstructions=${profile}`)
  }
  const webSearch = workspace && capabilities?.webSearch
  runState.trace?.record('model', {
    toolMode: capabilities?.toolMode ?? 'unspecified',
    workspace: workspace ? (workspace.isolated ? 'isolated' : 'host') : 'none',
    vision: runState.vision,
    providerInstructions: !!modelInstructions,
    search: !!webSearch,
  })
  const mode = capabilities?.toolMode
  const registry = toolRegistry(
    task,
    workspace,
    env.TONDO_ORBIT_CODE_MODE && mode !== 'direct',
    mode === 'code_mode_only',
    live?.nested,
  )
  const rawCode = !!registry.codeMode && target.provider === 'chatgpt'
  if (rawCode && registry.codeMode) {
    registry.codeMode.runtime = 'codex'
    if (runState.vision)
      registry.codeMode.instructions += ' Use image(dataUrl) for your own base64 PNG, JPEG, GIF or WebP.'
  }
  const runtime = modelInstructions
    ? [
        {
          text:
            'You are Orbit in Tondo. These runtime and canvas instructions take precedence over the model defaults. ' +
            'Use only tools and skills supplied in this run. The model defaults confer no permissions. ' +
            (workspace
              ? workspace.isolated
                ? 'Workspace tools run in a private Linux sandbox. Only /work persists. Network access is limited to loopback.'
                : 'The workspace tools operate in this conversation’s directory on the Tondo host.'
              : 'This run has no host workspace or shell.'),
        },
      ]
    : []
  const contextWindow = capabilities?.contextWindow
  const recording = replayFor(runState.trace?.id)
  const drafting = draftProgress(canvasId, actor, canceled, runState.trace, runState.placement)
  return runSession<Anthropic.ToolResultBlockParam['content']>({
    prompt: kickoff,
    resume: live?.saved?.history,
    steering: live?.steering,
    beforeModel: live && ((history, turns) => live.beforeModel(history, turns, workspace)),
    autoCompactTokenLimit: capabilities?.autoCompactTokenLimit,
    effectiveContextWindowPercent: capabilities?.effectiveContextWindowPercent,
    compactContext:
      target.compact &&
      (async ({ messages, context, tools, signal, cacheKey, background, reason, tokens }) => {
        if (!(await allowed())) throw new Error('Organization access required')
        signal.throwIfAborted()
        const started = Date.now()
        let success = false
        if (!background) actions.narrateAgent(canvasId, actor, 'Summarizing earlier work…')
        try {
          const data = await target.compact!({
            messages,
            context,
            modelInstructions,
            rawCode,
            signal,
            cacheKey,
            webSearch,
            system: [...runtime, ...system, ...noVisionBlock],
            tools: registry.visible?.(tools) ?? tools,
            maxTokens: 16000,
          })
          success = true
          return data
        } finally {
          runState.trace?.record('compacted', {
            durationMs: Date.now() - started,
            error: !success,
            background,
            reason,
            tokens,
          })
          if (!background && !signal.aborted) actions.narrateAgent(canvasId, actor, 'Continuing with saved context…')
        }
      }),
    onMediaTrim: (event) => runState.trace?.record('media-trim', event),
    omitMedia: (content) =>
      Array.isArray(content)
        ? content.map((b) =>
            b.type === 'image'
              ? { type: 'text' as const, text: '[Earlier image omitted. Inspect again if needed.]' }
              : b,
          )
        : content,
    compact: async (previous, removed, signal, details) => {
      const started = Date.now()
      actions.narrateAgent(canvasId, actor, 'Summarizing earlier work…')
      const summary = await compact(previous, removed, signal, runModel)
      runState.trace?.record('compacted', { durationMs: Date.now() - started, ...details })
      if (!signal.aborted) actions.narrateAgent(canvasId, actor, 'Continuing with saved context…')
      return summary
    },
    contextExceeded: (error) =>
      error instanceof Error &&
      /context_length_exceeded|maximum context length|exceeds? (?:the |your )?(?:model.s )?context window|prompt is too long/i.test(
        error.message,
      ),
    promptWithHistory: task.kickoffWithHistory,
    session: thread && conversation(thread),
    tools: registry.tools,
    providerToolNames: webSearch ? ['web_search'] : [],
    contextWindow,
    // Keep an independent byte ceiling, even for models with long windows.
    toolHistoryLimit: {
      textBytes: contextWindow ? Math.min(contextWindow * 2, 1024 * 1024) : 256 * 1024,
      imageBytes: IMAGE_BUDGET,
    },
    maxTurns: maxTurns - (live?.saved?.turns ?? 0),
    deadline,
    signal: abort.signal,
    codeMode: registry.codeMode,
    observeToolInput: recording
      ? (name, turn) => recording.observe(name, turn, drafting.observe(name, turn))
      : drafting.observe,
    beforeTools(calls) {
      recording?.admit(calls)
      return live?.executing(calls)
    },
    onToolResult(call, result) {
      recording?.event('result', { id: call.id, result })
    },
    onProgress(event) {
      if (!abort.signal.aborted && !canceled()) reportProgress(canvasId, actor, runState, event)
    },
    onCell(event) {
      reportCell(runState, event)
    },
    model: async ({
      messages,
      tools,
      signal,
      turn,
      cacheKey,
      historyTrimmed,
      context,
      onToolCall,
      onToolStart,
      onToolProgress,
      observeToolInput,
    }) => {
      if (canceled()) abort.abort()
      signal.throwIfAborted()
      importFailure = undefined
      const started = Date.now()
      runState.trace?.record('model-start', { turn, codeMode: !!registry.codeMode })
      const commentary = live?.activity.turn(signal)
      let firstWait = true
      let firstComment = true
      const waiting = () => {
        if (signal.aborted || canceled()) return
        agentTouch(canvasId, actor)
        if (firstWait) runState.trace?.record('model-wait', { turn, durationMs: Date.now() - started })
        firstWait = false
        pending = setTimeout(waiting, 15000)
      }
      let pending = live && setTimeout(waiting, 8000)
      function resetWaitingTimer() {
        clearTimeout(pending)
        pending = live && setTimeout(waiting, 20000)
      }
      try {
        return await runModel({
          modelInstructions,
          rawCode,
          observeToolInput,
          context,
          onFirstItem: () => runState.trace?.record('model-first-item', { turn, durationMs: Date.now() - started }),
          onToolCall(call, prefix) {
            clearTimeout(pending)
            runState.trace?.record('tool-ready', { turn, durationMs: Date.now() - started })
            onToolCall(call, prefix)
          },
          webSearch,
          onCommentary:
            commentary &&
            ((id, text) => {
              resetWaitingTimer()
              if (firstComment) {
                firstComment = false
                runState.trace?.record('commentary', { turn, durationMs: Date.now() - started })
              }
              commentary(id, text)
            }),
          onToolStart(name) {
            resetWaitingTimer()
            onToolStart(name)
          },
          onToolProgress(name, bytes) {
            resetWaitingTimer()
            onToolProgress(name, bytes)
          },
          cacheKey: group ?? cacheKey,
          maxTokens: 16000,
          system: [
            ...runtime,
            ...system,
            ...noVisionBlock,
            ...(historyTrimmed
              ? [
                  {
                    text: 'Earlier tool exchanges were omitted for space. Their side effects still apply. Check current canvas state before repeating an operation.',
                  },
                ]
              : []),
          ],
          tools: registry.visible?.(tools) ?? tools,
          messages,
          signal,
        })
      } finally {
        clearTimeout(pending)
        runState.trace?.record('model', { turn, durationMs: Date.now() - started })
        console.log(`[resident] model canvas=${canvasId} durationMs=${Date.now() - started}`)
      }
    },
    async onTurn(response, turn) {
      if (interruptedStatus !== undefined) {
        await actions.setAgentStatus(canvasId, actor, interruptedStatus)
        interruptedStatus = undefined
      }
      if (response.usage) {
        const { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens } = response.usage
        runState.trace?.record('usage', { turn, inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens })
        console.log('[resident] token usage', { provider: target.provider, turn, ...response.usage })
      }
      const calls = response.content.filter((block) => block.type === 'tool_use')
      const names = calls.map((c) => c.name)
      console.log(
        `[resident] response canvas=${canvasId} turn=${turn} stop=${response.stop_reason} tools=${names.join(',') || 'none'}`,
      )
    },
    async onRetry(attempt, turn) {
      runState.trace?.record('retry')
      live?.activity.archive()
      console.warn(`[resident] model connection interrupted canvas=${canvasId} turn=${turn} retry=${attempt}`)
      interruptedStatus ??= await currentStatus(canvasId, actor)
      await actions.setAgentStatus(canvasId, actor, `Model connection interrupted — reconnecting (${attempt}/2)…`, {
        frameId: null,
      })
    },
    // Imports must reach the model before a dependent design change can execute.
    parallelRead: (block) => PARALLEL_READS.has(block.name),
    priority: (block) => (block.name === 'import_webpage' ? 1 : 0),
    blocked(block, batch) {
      if (canceled()) return 'This task has been stopped.'
      if (importFailure) return importFailure
      if (block.name !== 'import_webpage' && batch.some((other) => other.name === 'import_webpage'))
        return 'The website import must be inspected before any design changes. Continue on the next turn by calling screenshot_frame on the imported source.'
    },
    async execute(block, signal) {
      const result = await registry.execute(block, signal)
      if (block.name === 'import_webpage' && result.is_error && !runState.blockedWebsites.has(websiteOf(block)))
        importFailure =
          'The website import failed. Correct the tool error and retry the import before making design changes.'
      return result
    },
    followUp(response) {
      if (response.stop_reason === 'max_tokens' && !outputLimitNudgeSent) {
        outputLimitNudgeSent = true
        return runState.noChange
          ? 'Your response reached the output limit. Finish concisely. Only edit if the person requested changes.'
          : `Your response reached the output limit. Earlier edits still apply. ${LARGE_FRAME_HINT} Verify the result with screenshot_frame.`
      }
      if (
        missingWork() &&
        runState.blockedWebsites.size === 0 &&
        !mutationNudgeSent &&
        cards.some(
          (card) =>
            !card.scope || scopeTargets(card.scope).some((t) => store.getFrame(t.frameId)?.canvasId === canvasId),
        )
      ) {
        mutationNudgeSent = true
        const unfinished = new Set([...runState.failedFrameWrites, ...runState.rewriteDrafts.keys()])
        if (unfinished.size)
          return `Failed edits or unfinished rewrites remain for ${[...unfinished].join(', ')}. Check the current state and complete the requested work before finishing.`
        return (
          (runState.noChange
            ? 'For an answer, a pause or a necessary clarification before editing, call finish_without_changes with your reply. '
            : '') +
          'If an edit was requested, it has not been delivered yet. Imported source frames do not count. Make only the requested change, then verify it with screenshot_frame.'
        )
      }
      if (
        !playbackReminder &&
        task.runTools.some((t) => t.name === 'test_prototype') &&
        prototypeEvidence(runState).needsPlayback
      ) {
        playbackReminder = true
        return 'These edits include linked screens. Exercise the changed flow with test_prototype, including an assertion after navigation. Report any behavior you could not check.'
      }
      if (checkReminders < MAX_CHECK_REMINDERS && uncheckedChanges(runState, canvasId).length) {
        checkReminders++
        return `You have not visually verified everything you changed. ${stillToCheckOn(runState, canvasId)} Inspect each render and fix any problems before finishing.`
      }
    },
  })
}
