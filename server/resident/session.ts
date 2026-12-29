import { pendingRecovery, RecoveryError } from '../orbit/recovery.ts'
import { loadOrbit } from '../orbitRuntime.ts'
import { env } from '../env.ts'
import { scopeTargets } from '../../shared/cardScope.ts'
import { isAgentsTask } from '../../shared/agentIdentity.ts'
import { store } from '../store.ts'
import type { AgentModel, AgentTurnRequest } from '../agentModel.ts'
import { REDESIGN_RE } from './prompts.ts'
import { type RunState, websiteOf, uncheckedChanges, stillToCheckOn } from './runState.ts'
import { LARGE_FRAME_HINT } from './frameHtml.ts'
import { drafting } from './progress.ts'
import { runOnHost } from '../orbit/hostAccess.ts'
import type { WorkspaceTools } from './workspace.ts'
import type { Thread } from './thread.ts'
import { openRun } from './liveRun.ts'
import { compact } from './compact.ts'
import { PARALLEL_READS } from './toolReads.ts'
import { conversation } from './conversation.ts'
import { createHash, randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import type { CodeMode } from '../../packages/orbit/index.ts'
import type { Actor, AgentTask, TaskFeedback } from '../../shared/types.ts'
import * as actions from '../actions.ts'

// Keep screenshots, completion, approvals, paid generation and imports on the
// direct path. Each permitted script call goes through the same dispatcher.
const SCRIPT_TOOLS = new Set([
  'list_files',
  'read_file',
  'copy_image_to_canvas',
  'list_fonts',
  'get_frame_images',
  'create_frame',
  'edit_frame_html',
  'set_frame_html',
  'update_frame',
  'create_canvas_page',
  'set_page_background',
  'export_frame',
  'set_prototype_start',
  'create_tokens',
  'set_tokens',
  'set_token_themes',
  'get_component',
  'create_component',
  'create_components',
  'update_component',
  'update_instances',
  'list_frames',
  'get_canvas',
  'get_frame_html',
  'inspect_frame',
  'get_tokens',
  'list_components',
  'list_guidelines',
  'get_guidelines',
  'get_prototype',
])

export function canvasCodeMode(
  tools: readonly Anthropic.Tool[],
  execute: (block: Anthropic.ToolUseBlockParam) => Promise<Anthropic.ToolResultBlockParam>,
): CodeMode {
  const granted = tools.filter((tool) => SCRIPT_TOOLS.has(tool.name))
  return {
    tools: granted,
    async execute(name, input, signal) {
      if (!granted.some((tool) => tool.name === name)) throw new Error('Tool unavailable in Code Mode.')
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Expected tool arguments as an object.')
      if (name === 'list_frames' && 'previews' in input && input.previews)
        throw new Error('Use list_frames directly for visual previews.')
      signal.throwIfAborted()
      const result = await execute({ type: 'tool_use', id: randomUUID(), name, input })
      const content = result.content
      if (typeof content !== 'string') throw new Error('Use the direct tool for this result.')
      if (result.is_error) throw new Error(content)
      try {
        return JSON.parse(content)
      } catch {
        return content
      }
    },
  }
}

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
  execute(block: Anthropic.ToolUseBlockParam, fromWorkspace?: boolean): Promise<Anthropic.ToolResultBlockParam>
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
    return await runOnHost(task.abort, async () => {
      const { workspaceTools } = await import('./workspace.ts')
      const workspace = workspaceTools(task, user, root)
      try {
        if (live.saved?.workspaceUsed) await workspace.checkExisting()
        return await driveSession(task, thread, workspace, live)
      } finally {
        await workspace.close()
      }
    })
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
    runTools,
    kickoff,
    runState,
    allowed,
    canceled,
    abort,
    missingWork,
    connectionErrors,
    execute: direct,
  } = task
  let mutationNudgeSent = false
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
  const codeMode = env.TONDO_ORBIT_CODE_MODE ? canvasCodeMode(runTools, direct) : undefined
  if (codeMode)
    system.push({
      text: 'Use code_mode to combine canvas reads and edits, including list_files and read_file for canvas, account or workspace files. Use copy_image_to_canvas before placing an image from elsewhere. Await each operation. Edits take effect immediately, even if the script later fails. Check the current state before retrying. Verify changed designs with the direct screenshot tools.',
      cache: true,
    })
  return runSession<Anthropic.ToolResultBlockParam['content']>({
    prompt: kickoff,
    resume: live?.saved?.history,
    steering: live?.steering,
    beforeModel: live && ((history, turns) => live.beforeModel(history, turns, workspace)),
    compact: async (previous, removed, signal) => {
      actions.narrateAgent(canvasId, actor, 'Summarizing earlier work…')
      const summary = await compact(previous, removed, signal, runModel)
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
    tools: workspace ? [...runTools, ...workspace.tools] : runTools,
    toolHistoryLimit: { textBytes: 256 * 1024, imageBytes: 8 * 1024 * 1024 },
    maxTurns: maxTurns - (live?.saved?.turns ?? 0),
    deadline,
    signal: abort.signal,
    codeMode,
    model: async ({ messages, tools, signal, cacheKey, historyTrimmed }) => {
      if (canceled()) abort.abort()
      signal.throwIfAborted()
      importFailure = undefined
      const started = Date.now()
      return runModel({
        onCommentary: live?.activity.turn(signal),
        onToolStart(name) {
          if (!signal.aborted && !canceled()) drafting(canvasId, actor, name)
        },
        cacheKey: group ?? cacheKey,
        maxTokens: 16000,
        system: [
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
        tools,
        messages,
        signal,
      }).then((response) => {
        console.log(`[resident] model canvas=${canvasId} durationMs=${Date.now() - started}`)
        return response
      })
    },
    async onTurn(response, turn) {
      if (interruptedStatus !== undefined) {
        await actions.setAgentStatus(canvasId, actor, interruptedStatus)
        interruptedStatus = undefined
      }
      if (response.usage) {
        console.log('[resident] token usage', { provider: target.provider, turn, ...response.usage })
      }
      const calls = response.content.filter((block) => block.type === 'tool_use')
      const names = calls.map((c) => c.name)
      if (calls.length) await live?.executing(calls)
      console.log(
        `[resident] response canvas=${canvasId} turn=${turn} stop=${response.stop_reason} tools=${names.join(',') || 'none'}`,
      )
    },
    async onRetry(attempt, turn) {
      live?.activity.archive()
      console.warn(`[resident] model connection interrupted canvas=${canvasId} turn=${turn} retry=${attempt}`)
      interruptedStatus ??= await currentStatus(canvasId, actor)
      await actions.setAgentStatus(canvasId, actor, `Model connection interrupted — reconnecting (${attempt}/2)…`)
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
      runState.signal = signal
      const frameId = (block.input as { frame_id?: unknown } | null)?.frame_id
      const started = Date.now()
      const answer = workspace?.has(block.name) ? await workspace.execute(block, signal) : await direct(block)
      const frame = typeof frameId === 'string' && /^[\w-]{1,100}$/.test(frameId) ? ` frame=${frameId}` : ''
      console.log(
        `[resident] tool canvas=${canvasId} name=${block.name}${frame} outcome=${answer.is_error ? 'error' : 'ok'} durationMs=${Date.now() - started}`,
      )
      if (block.name === 'import_webpage' && answer.is_error && !runState.blockedWebsites.has(websiteOf(block)))
        importFailure =
          'The website import failed. Correct the tool error and retry the import before making design changes.'
      return answer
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
      if (checkReminders < MAX_CHECK_REMINDERS && uncheckedChanges(runState, canvasId).length) {
        checkReminders++
        return `You have not visually verified everything you changed. ${stillToCheckOn(runState, canvasId)} Inspect each render and fix any problems before finishing.`
      }
    },
  })
}
