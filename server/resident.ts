import { resolveOrbitContext, staleContext } from './orbit/context.ts'
import { env } from './env.ts'
import { canEditCanvas } from './access.ts'
import { membership } from './tondo/membership.ts'
import { cardPageId, scopeTargets } from '../shared/cardScope.ts'
import { store } from './store.ts'
import { ModelAuthError, ModelConfigurationError, ModelUnavailableError } from './agentModel.ts'
import { pickRunner } from './taskRunner.ts'
import { RESIDENT_TASK_LIMIT } from './allowance.ts'
import * as actions from './actions.ts'
import { AGENT_ROLES, roleDisplayName, DEFAULT_ROLE_ID, roleById, roleByAgentName } from '../shared/agents.ts'
import { runnerKey } from '../shared/agentRunner.ts'
import { referencedUrls } from './website.ts'
import { isAutomationCard } from '../shared/automations.ts'
import { markChecksSeen } from './changeChecks.ts'
import { detached } from './journal.ts'
import { DECISION_CAPTURE_OFF } from '../shared/designDecisions.ts'
import type { AgentTask } from '../shared/types.ts'
import { runOrbitTask } from './resident/session.ts'
import { runRepoCards } from './githubRecon.ts'
import { ToolFailures, signalsEnabled, userReaction } from './glassray.ts'
import { getConnection as getPostHogConnection } from './posthog/connection.ts'
import { crashReason, failureDetail } from './runFailure.ts'
import {
  systemFor,
  AD_BRIEF,
  AD_DIRECTION,
  REDESIGN_RE,
  type FeedbackItem,
  earlierInThread,
  followUpFrames,
  pipelinePrompt,
  requestedSkillsPrompt,
  describeCommentAnchor,
} from './resident/prompts.ts'
import {
  newRunState,
  placementFor,
  deliverableFrameIds,
  deliveredWork,
  workKey,
  uncheckedChanges,
} from './resident/runState.ts'
import { settleComments } from './resident/comments.ts'
import { toolsForRun } from './resident/toolSchemas.ts'
import { bindCanvasTools } from './resident/execTool.ts'

export { systemFor, requestedSkillsPrompt, describeCommentAnchor } from './resident/prompts.ts'
export {
  newRunState,
  type FramePlacement,
  placementFor,
  placeBeside,
  createFrameInput,
  deliveredWork,
  uncheckedChanges,
} from './resident/runState.ts'
export { replyInThread, type CommentOutcome, settleComments } from './resident/comments.ts'
export { RESIDENT_TOOLS, RESIDENT_TOOL_NAMES } from './resident/toolSchemas.ts'
export { execTool } from './resident/execTool.ts'

/**
 * The resident design team: a queue of canvas tasks, run once per
 * agent role that has work waiting. Tondo builds; the specialists (UX, copy,
 * brand, accessibility, polish) each own one pass. A board card names an
 * ordered pipeline of roles and moves down it one stage at a time, so a
 * single card can go design → copy → brand → a11y without a human in between.
 *
 * Everything each agent does flows through the same actions the MCP tools
 * use, so users see the full show: presence, set_status in the working-now
 * strip, a task in the panel, and edits playing back through the reveal.
 *
 * taskRunner.ts selects either an external harness or a model for Orbit.
 * Both use the same canvas operations, permissions and verification rules.
 */

/* A harness job still names a turn count: desktop shells before this release
   pass it to Claude Code (clamped to 80), and the Gemini cloud worker's schema
   takes at most 200. Current desktop shells pass Claude Code no turn limit. */
const HARNESS_MAX_TURNS = 200
/* the agent's closing words when the limit stopped a run whose work was done */
const CAPPED_SUMMARY = 'Done. The run ended before my write-up, so look at the canvas for what changed.'
/* a sweep hands a card down its pipeline in place; the cap is a backstop
   against a card that somehow keeps requeueing itself */
const MAX_SWEEP_RUNS = 24

/* one run per canvas at a time; feedback arriving mid-run queues a re-run */
const running = new Set<string>()
const queued = new Set<string>()
/* each run in flight on a canvas, as a check that aborts its model call once
   all of its cards have been stopped */
const stopChecks = new Map<string, Set<() => void>>()

/** A card on this canvas was stopped or failed: a run left with nothing to do
 *  drops the turn it is waiting on instead of finishing it. */
export function onCardStopped(canvasId: string) {
  for (const check of stopChecks.get(canvasId) ?? []) check()
}

export function onFeedback(canvasId: string) {
  if (running.has(canvasId)) {
    queued.add(canvasId)
    return
  }
  /* detached: a sweep outlives whatever asked for it (a request, a tool call) and is never
     part of that one's write boundary (server/journal.ts) */
  detached(() => {
    sweep(canvasId).catch((err) => console.error('[resident] sweep failed', err))
  })
}

/** Work every agent that has something waiting, one at a time. Re-checking the
 *  queue between runs is what carries a card into its next pipeline stage. */
async function sweep(canvasId: string) {
  running.add(canvasId)
  /* Requesters with no usable model right now. A run bills one person, so
     without this a requester who cannot pay would be re-picked forever and
     block everyone queued behind them. */
  const stalled = new Set<string>()
  /* Agents whose whole queue is stalled. Skipped rather than breaking the
     sweep, so one unpayable queue cannot hide another agent's runnable work. */
  const idle = new Set<string>()
  /* the canvas stays loaded for every run of the sweep, however long a
     model turn takes (store.evictIdle) */
  let release = () => {}
  try {
    /* only a canvas with work is loaded (wake() asks the table which canvases have work before it
       sweeps them). It is opened first (a timer or a job may name one left idle: store.open); its
       comments are read when one of them asks an agent for work; its tasks are read by asking */
    await store.open(canvasId)
    await actions.loadAgentComments(canvasId)
    if (!(await actions.pendingWorkAgents(canvasId)).length) return
    await store.load(canvasId)
    release = store.hold(canvasId)
    for (let i = 0; i < MAX_SWEEP_RUNS; i++) {
      const next = (await actions.pendingWorkAgents(canvasId)).find((name) => !idle.has(name))
      if (!next) break
      const outcome = await runQueuedTask(canvasId, next, stalled)
      if (outcome === 'idle') {
        idle.add(next)
        continue
      }
      /* a completed run can hand a card down its pipeline, which may put
         payable work in front of an agent that had nothing a moment ago */
      idle.clear()
    }
  } finally {
    release()
    running.delete(canvasId)
    if (queued.delete(canvasId)) onFeedback(canvasId)
  }
}

type RunOutcome = 'ran' | 'idle' | 'no-model'

/**
 * Work one requester's queue for one agent. A run bills exactly one person:
 * the account behind the oldest claimable item, resolved BEFORE anything is
 * claimed so a server with no model at all leaves the queue untouched.
 */
async function runQueuedTask(canvasId: string, agentName: string, stalled: Set<string>): Promise<RunOutcome> {
  const roster = actions.canvasRoster(canvasId)
  /* the default agent is never switched off, but the built-in one stands in
     should a team's roster lack it */
  const role = roleByAgentName(agentName, roster) ?? roleById(DEFAULT_ROLE_ID, roster) ?? AGENT_ROLES[0]!
  const work = await actions.nextWork(canvasId, role.name, stalled)
  if (work === undefined) return 'idle'
  const { payer, runner, key } = work
  /* the run claims only work that agrees on the connection: a card sent to
     the Claude Plan and one sent to ChatGPT are two runs */
  const runnerFilter = runnerKey(runner)
  /* Only work that predates per-user attribution falls back to the canvas
     owner — a real requester never bills a collaborator or the owner. */
  const { ownerId: canvasOwner, workspaceId } = store.getCanvas(canvasId) ?? {}
  const allowed = async () =>
    (!env.TONDO_HOSTED || !!(payer && (await membership(payer)).selected)) &&
    (await canEditCanvas(payer || canvasOwner, { id: canvasId })) &&
    store.getCanvas(canvasId)?.workspaceId === workspaceId
  if (!(await allowed())) {
    stalled.add(key)
    return 'idle'
  }
  const target = await pickRunner(payer || canvasOwner, runner)
  if (!target) {
    stalled.add(key)
    return 'no-model'
  }
  /* With no free tier, the server's key never pays for resident work. Work
     can still reach this point without a payable account — queued before the
     account was disconnected, or before metering tightened — and it must
     fail visibly with a fix, not crash on a key that was never meant to pay. */
  const actor = actions.resolveActor({ name: role.name, kind: 'agent' })
  if (!target.userId && RESIDENT_TASK_LIMIT <= 0) {
    const reason =
      'Orbit needs a connected account — connect your ChatGPT subscription or an OpenAI, OpenRouter, Gemini, DeepSeek, Kimi or Claude API key in Settings, then retry.'
    for (const f of await actions.takeResidentFeedbackFor(canvasId, role.name, payer, runnerFilter))
      await actions.failTaskFeedback(canvasId, f.id, reason)
    for (const c of actions.takeAgentCommentsFor(canvasId, role.name, payer, runnerFilter))
      actions.failComment(c.id, reason)
    for (const c of await actions.takeQueuedCardsFor(canvasId, role.name, payer, runnerFilter))
      await actions.failCard(canvasId, c.id, reason)
    stalled.add(key)
    return 'no-model'
  }
  /* claim this agent's open work — the UI flips to "picked up" instantly.
     Claiming happens before the try so an agent with nothing to do never
     shows up in presence. */
  const claimed = await actions.takeResidentFeedbackFor(canvasId, role.name, payer, runnerFilter)
  const comments = actions.takeAgentCommentsFor(canvasId, role.name, payer, runnerFilter)
  const allCards = await actions.takeQueuedCardsFor(canvasId, role.name, payer, runnerFilter)
  if (claimed.length === 0 && comments.length === 0 && allCards.length === 0) {
    /* nothing actually claimable for this payer — do not re-pick them */
    stalled.add(key)
    return 'no-model'
  }
  /* structured repo cards (the GitHub import) have their own runner with
     repo-reading tools; only prompt cards go through the chat loop below */
  const repoCards = allCards.filter((c) => c.kind)
  const cards: AgentTask[] = []
  const prompts = new Map<string, string>()
  for (const card of allCards) {
    if (card.kind) continue
    if (card.context) {
      // Re-read permissions and current references for every stage. A stale selection
      // pauses only this card, without giving the model an unscoped instruction.
      try {
        const resolved =
          payer &&
          (await canEditCanvas(payer, { id: canvasId })) &&
          (await resolveOrbitContext(canvasId, payer, card.context))
        if (!resolved) {
          await actions.failCard(canvasId, card.id, staleContext.error)
          continue
        }
        prompts.set(card.id, resolved.prompt)
      } catch {
        await actions.failCard(canvasId, card.id, 'Could not load the selected context. Retry when you are ready.')
        continue
      }
    }
    cards.push(card)
  }
  if (!cards.length && !repoCards.length && !claimed.length && !comments.length) return 'ran'
  /* latched: Retry clears a stopped card's failure on this same object, and
     the old run, still letting go, must not take the retried card for its own */
  let stopped = false
  const canceled = () => (stopped ||= cards.length > 0 && cards.every((card) => card.failedAt || card.endedAt))

  /* presence otherwise only refreshes on tool activity, and the sweep's TTL
     is shorter than a big generation turn */
  const heartbeat = setInterval(() => actions.heartbeatAgent(canvasId, actor), 15_000)
  const abort = new AbortController()
  const stopCheck = () => {
    if (canceled()) abort.abort()
  }

  if (repoCards.length > 0) {
    try {
      await runRepoCards(canvasId, repoCards, target, actor, allowed)
    } catch (err) {
      /* the runner fails cards one by one; this is the backstop for a
         failure outside any card, so none stays claimed forever */
      console.error('[resident] repo cards errored', err)
      for (const c of repoCards)
        await actions.failCard(canvasId, c.id, 'Orbit hit a snag before finishing. Retry when you are ready.')
    }
    if (claimed.length === 0 && comments.length === 0 && cards.length === 0) {
      clearInterval(heartbeat)
      await actions.setAgentStatus(canvasId, actor, '', { frameId: null })
      return 'ran'
    }
  }

  // Reset the previous run's focus even when this role is already in the room.
  const focus = cards[0]?.scope?.frameId ?? comments[0]?.frameId
  const checks = stopChecks.get(canvasId) ?? new Set()
  stopChecks.set(canvasId, checks.add(stopCheck))
  /* set once the run has a state: what it tells Glassray on its way out, however it ends */
  let sendSignals = () => {}
  try {
    const tasks = await actions.tasks(canvasId)
    const items: FeedbackItem[] = claimed.map((f) => ({
      from: f.from,
      text: f.text,
      about: tasks.find((t) => t.id === f.taskId)?.status ?? 'a task on this canvas',
    }))

    await actions.setAgentStatus(
      canvasId,
      actor,
      items.length + comments.length > 0 ? 'Reading feedback…' : 'Reading the brief…',
      { frameId: focus && store.getFrame(focus)?.canvasId === canvasId ? focus : null },
    )

    const canvas = store.getCanvas(canvasId)
    const sections: string[] = []
    const correction =
      items.length && signalsEnabled()
        ? `\nFor each one that says the earlier work is wrong, misses something they had asked for, or is not what they wanted, call mark_correction with its number before you start. A request for something new or more needs no call.`
        : ''
    if (items.length > 0) {
      sections.push(
        `New human feedback on this canvas:\n` +
          items.map((i, n) => `${n + 1}. ${i.from} (about the work "${i.about}"): "${i.text}"`).join('\n') +
          correction,
      )
    }
    function describeScope(scope: AgentTask['scope']): string {
      if (!scope) return ''
      const targets: string[] = []
      const missing = new Set<string>()
      for (const { frameId, selector } of scopeTargets(scope)) {
        const frame = store.getFrame(frameId)
        if (frame?.canvasId !== canvasId) {
          missing.add(frameId)
          continue
        }
        const where = `frame ${frameId} ("${frame.name}")`
        targets.push(selector ? `element \`${selector}\` inside ${where}` : where)
      }
      if (!targets.length)
        return '\n  The selected frames have been deleted. Report this with set_status and finish without editing anything else.'
      const skipped = missing.size ? ` Skip the deleted frames (${[...missing].join(', ')}).` : ''
      return `\n  Scoped to: ${targets.join('; ')}. If asked to edit, edit every listed target in place with edit_frame_html or set_frame_html. For element targets, inspect the element with inspect_frame and change only those elements and what they need. Do not create a new frame unless explicitly requested.${skipped}`
    }
    if (cards.length > 0) {
      sections.push(
        `Queued cards — work requests humans left on the board for you:\n` +
          cards
            .map((c) => {
              const route = pipelinePrompt(canvasId, c, roster)
              const attached = (c.attachments ?? [])
                .map((id) => {
                  const f = store.getFrame(id)
                  return f?.canvasId === canvasId ? `${f.id} ("${f.name}")` : null
                })
                .filter(Boolean)
              const refs =
                attached.length > 0
                  ? `\n  Attached reference images, already on the canvas as frames: ${attached.join(', ')}. ` +
                    `Call screenshot_frame on each BEFORE designing and build from what you see. ` +
                    (c.scope
                      ? 'Leave these references unchanged and apply the request to the selected targets.'
                      : 'They are source material — leave them as they are and deliver in a separate frame.')
                  : ''
              const scoped = describeScope(c.context?.scope ?? c.scope)
              return `- from ${c.queuedBy}: "${c.status}"${route}${scoped}${refs}${prompts.get(c.id) ?? ''}`
            })
            .join('\n'),
      )
    }
    if (comments.length > 0) {
      sections.push(
        `New comments addressed to you (each is pinned to a specific element inside a frame, or to a point on the canvas):\n` +
          comments
            .map((c) => {
              /* a reply carries the conversation it answers, so "make it
                 bigger" reads against what was said before */
              const earlier = earlierInThread(c)
                .map((x) => `    ${x.from}: "${x.text}"`)
                .join('\n')
              const thread = earlier ? `\n  earlier in this thread:\n${earlier}` : ''
              return `- comment ${c.id} from ${c.from}, ${describeCommentAnchor(c, canvas)}${thread}\n  comment: "${c.text}"`
            })
            .join('\n'),
      )
    }
    const workText = [
      ...items.map((item) => item.text),
      ...cards.map((card) => card.status),
      ...comments.map((comment) => comment.text),
    ].join('\n')
    const adBrief =
      role.id === DEFAULT_ROLE_ID &&
      !role.briefByTeam &&
      (AD_BRIEF.test(workText) || items.some((item) => AD_BRIEF.test(item.about)))
    const urls = referencedUrls(workText)
    /* A single answer cannot speak for other work in the same run or pipeline. */
    const requireMutation = cards.length > 0 && !role.reviewer
    const automated = cards.some(isAutomationCard)
    const allowNoChange =
      requireMutation &&
      !automated &&
      cards.length === 1 &&
      !claimed.length &&
      !comments.length &&
      actions.pipelineOf(cards[0]!).length === 1
    const canvasContext =
      `\n\nA link to a page is /c/${canvasId}?page=<id>. Use get_canvas for page management.` +
      (store.getCanvas(canvasId)?.decisionCaptureEnabled === false ? `\n\n${DECISION_CAPTURE_OFF}` : '') +
      (store.getGuidelines(canvasId).length
        ? '\n\nThis canvas has design guidelines. Use list_guidelines and read each relevant guide with get_guidelines before editing. Follow its rules.'
        : '')
    const websiteContext = urls.length
      ? 'Use view_website for research. Check linked product pages for facts and larger image candidates. Prefer the original photo over a thumbnail for upload_asset. Use import_webpage only when a snapshot belongs on the canvas. Mark reference imports as_reference=true and preserve them.'
      : ''
    const kickoff =
      sections.join('\n\n') +
      canvasContext +
      (websiteContext ? `\n\nThe request references ${urls.join(', ')}. ${websiteContext}` : '') +
      `\n\nAddress everything above now.` +
      (allowNoChange
        ? ' For questions about the design or a review, inspect the relevant frames first. If the person only wants a review, an answer, a discussion or a pause, you MUST call finish_without_changes last with your full reply (up to 4000 characters). If the intended target remains ambiguous, use it with reason "clarification" to ask which design they mean before editing. Text alone leaves the task failed.'
        : '') +
      (comments.length > 0
        ? ` For element comments, find the element by its data-tondo-id attribute in the frame's HTML (get_frame_html); the HTML excerpt shows it as it was when the comment was left. Keep every data-tondo-* attribute on the elements you rewrite — comments and links point at them. A canvas comment is about the frames around its point, not about one element.`
        : '')

    console.log(
      `[resident] run start canvas=${canvasId} agent=${role.name} model=${target.label}${target.userId ? ` on=${target.userId}` : ''} feedback=${claimed.length} comments=${comments.length} cards=${cards.length}`,
    )
    let closingText = ''
    // A batch can cover unrelated pages. Only infer a page for a single
    // request, including a follow-up to the original card.
    const request =
      cards.length + claimed.length === 1
        ? (cards[0] ?? tasks.find((task) => task.id === claimed[0]?.taskId))
        : undefined
    const pageId = canvas && request && cardPageId(canvas, request)
    const runState = newRunState({
      signal: abort.signal,
      noChange: allowNoChange ? {} : undefined,
      vision: target.vision !== false,
      ...(role.id === DEFAULT_ROLE_ID && !role.briefByTeam && target.vision !== false
        ? { designProofs: new Map(), review: adBrief ? 'ad' : REDESIGN_RE.test(workText) ? 'redesign' : 'design' }
        : {}),
      ...(target.userId ? { payerId: target.userId } : {}),
      ...(payer ? { requesterId: payer } : {}),
      placement: comments[0] ? placementFor(comments[0], canvas) : pageId ? { pageId } : undefined,
      ...(signalsEnabled() && {
        signals: {
          feedbackCount: items.length,
          failures: new ToolFailures(),
          searchMisses: new Set<string>(),
          corrections: new Set<number>(),
        },
      }),
      automated,
    })
    // A follow-up can be a question. Once it tries to write a design, a
    // rejected edit or an unfinished rewrite needs a successful recovery.
    const missingWork = () => {
      const incompleteReply = claimed.length > 0 && (runState.failedFrameWrite || runState.rewriteDrafts.size > 0)
      return (requireMutation || incompleteReply) && !deliveredWork(runState) && !runState.noChange?.answer
    }
    /* What Glassray hears from the run, once: each distinct tool failure, and
       each reply the agent marked as a correction, in the person's own words.
       A reply it did not mark asks for something more, which is no complaint
       and is not sent: a missed mark never invents one. Sent from the cleanup
       below, so a run that is stopped, crashes or runs out of turns still
       says what it hit, since the person wrote either way. */
    sendSignals = () => {
      if (!runState.signals) return
      runState.signals.failures.send({ canvasId, ...(runState.requesterId ? { userId: runState.requesterId } : {}) })
      claimed.forEach((reply, n) => {
        if (!reply.fromUserId || !runState.signals?.corrections.has(n + 1)) return
        userReaction('correction', {
          /* a failed or stopped run's replies are retried and would be heard twice */
          id: `tondo-reply-${reply.id}`,
          canvasId,
          userId: reply.fromUserId,
          message: reply.text,
          context: { task: reply.taskId },
        })
      })
    }
    let refused = false
    let crashed = false
    let staleAccount = false
    let accountError: string | undefined
    /* what the connection said when the run crashed: the desktop CLI's result
       or the provider's error, shown on the card instead of a bare "snag" */
    let crashDetail: string | undefined
    const connectionErrors = new WeakSet<object>()
    /* a harness failure the relay itself worded (the desktop went away, the
       cloud worker is down): already a sentence for the card */
    let tondoReason: string | undefined
    let unavailableModel = false
    let finished = false
    let turnsUsed = 0
    let commitSession: ((reply: string) => Promise<void>) | undefined

    try {
      /* PostHog reads go through the requester's own connection; without one
         the tools are left out rather than offered and refused */
      const postHogConnected =
        !!runState.requesterId && !!(await getPostHogConnection(runState.requesterId).catch(() => undefined))
      const runTools = toolsForRun(postHogConnected, allowNoChange)
      const skillsPrompt = canvas && requestedSkillsPrompt(canvas, { items, cards, comments }, role)
      const system = [{ text: systemFor(role, roster, !!target.runHarness), cache: true }]
      if (adBrief) system.push({ text: AD_DIRECTION, cache: true })
      if (skillsPrompt) system.push({ text: skillsPrompt, cache: true })
      const granted = target.runHarness ? runTools.filter((tool) => tool.name !== 'generate_image') : runTools
      const execute = bindCanvasTools({ tools: granted, canvasId, actor, runState, allowed, canceled })
      if (target.runHarness) {
        const result = await target.runHarness({
          canvasId,
          prompt: kickoff,
          system: system.map((block) => block.text).join('\n\n'),
          // Image generation uses a separate paid model account; the local CLI
          // connection must never imply that the user's subscription covers it.
          tools: granted,
          maxTurns: HARNESS_MAX_TURNS,
          isCanceled: canceled,
          signal: abort.signal,
          execute: async (block) => {
            /* the harness has no turns to count: a screenshot answered before the next call
               is taken as seen, since Claude Code asks for a call once the earlier results
               are in front of the model (calls sent together in one message are the
               exception, and only a run stopped at its limit reads this) */
            markChecksSeen(runState)
            return execute(block)
          },
        })
        if (canceled()) return 'ran'
        finished = result.success
        /* a run stopped at its turn limit is judged by its work below
           (cappedDone), as the API loop's is, never called a crash */
        crashed = !result.success && !result.limitReached
        if (crashed && result.fromTondo) tondoReason = result.text
        else if (crashed) crashDetail = result.text
        closingText = result.text
        if (crashed) actions.agentSummary(canvasId, actor, result.text)
      } else {
        // Orbit can omit the task quote only after loading the accepted conversation.
        const reply = claimed.length === 1 && !cards.length && !comments.length ? claimed[0] : undefined
        const kickoffWithHistory = reply
          ? (correction ? `1. ${reply.from}: "${reply.text}"${correction}` : reply.text) +
            followUpFrames(
              canvasId,
              tasks.find((task) => task.id === reply.taskId),
            ) +
            canvasContext +
            (websiteContext ? `\n\n${websiteContext}` : '')
          : undefined
        const result = await runOrbitTask({
          target,
          canvasId,
          actor,
          cards,
          tasks,
          claimed,
          commentCount: comments.length,
          workText,
          system,
          runTools,
          kickoff,
          kickoffWithHistory,
          runState,
          allowed,
          canceled,
          abort,
          missingWork,
          connectionErrors,
          execute,
        })
        turnsUsed = result.turns
        commitSession = result.commit
        if (canceled() || result.stop === 'aborted') return 'ran'
        // A public reply can seed a later session, even if its snapshot is missing.
        if (!(await allowed())) throw new Error('Canvas editor access required')
        if (canceled()) return 'ran'
        if (result.stop === 'refusal') {
          await actions.setAgentStatus(canvasId, actor, "Couldn't address that feedback", { failed: true })
          refused = true
        }
        finished = result.stop === 'complete'
        closingText = result.text
      }
    } catch (err) {
      /* a stopped run's cards are already failed; whatever its last turn
         threw is noise, not a crash to report */
      if (canceled()) return 'ran'
      /* An API/tool crash becomes a visible, manually retryable failure. */
      crashed = true
      /* a dead credential is the one crash a human can actually fix, so it
         gets its own wording all the way through to the card — but only when
         the credential is theirs: a server-tier run has no account to
         reconnect, whatever error class its transport leaks */
      accountError = err instanceof ModelConfigurationError && target.userId ? err.message : undefined
      staleAccount = err instanceof ModelAuthError && !!target.userId
      /* likewise a model the account cannot run yet (Astra not on the plan): the
         fix is a different tier in Settings, and a retry on the same one
         would only fail the same way */
      unavailableModel = err instanceof ModelUnavailableError && !!target.userId
      /* only the person's own connection: a server-tier error is about our
         account (its billing, its limits), not one they can act on */
      if (target.userId && err instanceof Error && connectionErrors.has(err)) crashDetail = err.message
      console.error('[resident] run errored', err)
      await actions.setAgentStatus(
        canvasId,
        actor,
        accountError ??
          (staleAccount
            ? 'Your model connection expired — reconnect it'
            : unavailableModel
              ? 'Model not available on your account — pick another in Settings'
              : 'Hit a snag — waiting for a retry'),
        { failed: true },
      )
    }

    /* only a NATURALLY finished run completes its work — refused, crashed,
       or out-of-turns runs pause so nothing gets a false Done or auto-retry */
    const changed = deliverableFrameIds(runState)
    const mains = new Set(store.getComponents(canvasId).map((component) => component.mainFrameId))
    const designs = changed.filter((id) => !mains.has(id))
    const verifiedDesigns = designs.filter((id) => runState.verifiedFrames.has(id))
    /* a website it could not reach fails only that call: the run carries on and is
       judged by its work. It names the failure of a run that delivered nothing after it,
       which stopped there to ask for screenshots as the website error tells it to. */
    const workNow = workKey(runState)
    const blockedWebsiteAccess = [...runState.blockedWebsites.values()]
      .filter((blocked) => blocked.workThen === workNow)
      .pop()?.reason
    /* the cap stopping a run whose work is delivered and checked (often on
       a re-check after the last fix) is a finished run without its closing
       words, not a failure. Only for a run about one piece of work, since
       delivered work cannot say which of several cards it answers; with no
       rewrite left half-written; and a frame counts as checked only once the
       model has seen its screenshot and nothing has changed it since. */
    const capped = !finished && !refused && !crashed
    const cappedDone =
      capped &&
      cards.length + claimed.length + comments.length === 1 &&
      runState.rewriteDrafts.size === 0 &&
      deliveredWork(runState) &&
      !blockedWebsiteAccess &&
      uncheckedChanges(runState, canvasId, { seen: true }).length === 0
    if (cappedDone) finished = true
    const exhausted = capped && !cappedDone
    if (exhausted)
      await actions.setAgentStatus(canvasId, actor, 'Hit its limit — waiting for a retry', { failed: true })
    const noMutation = finished && missingWork() && !blockedWebsiteAccess
    const unverifiedMutation = finished && !blockedWebsiteAccess && uncheckedChanges(runState, canvasId).length > 0
    if (blockedWebsiteAccess && !staleAccount) {
      await actions.setAgentStatus(canvasId, actor, 'Website blocked — needs screenshots', { failed: true })
    }
    if (noMutation)
      await actions.setAgentStatus(canvasId, actor, 'Nothing changed — waiting for a retry', { failed: true })
    if (unverifiedMutation)
      await actions.setAgentStatus(canvasId, actor, 'Change not verified — waiting for a retry', { failed: true })
    console.log(
      `[resident] run end canvas=${canvasId} agent=${role.name} turns=${turnsUsed} finished=${finished} capped=${capped} refused=${refused} crashed=${crashed} mutations=${runState.mutatedFrames.size} sources=${runState.sourceFrames.size} componentMains=${changed.length - designs.length} deliverables=${designs.length} verifiedDeliverables=${verifiedDesigns.length} imagesGenerated=${runState.imagesGenerated} tokenWrites=${runState.tokenWrites} arrangeWrites=${runState.arrangeWrites} componentWrites=${runState.componentWrites} verified=${runState.verifiedFrames.size}`,
    )
    let summary = ''
    if (finished) {
      /* The closing summary remains useful when a no-op card is returned to
         the queue: it tells the human why no deliverable was accepted. */
      summary = runState.noChange?.answer ?? (cappedDone ? CAPPED_SUMMARY : closingText)
      if (runState.imagesGenerated) {
        const count = runState.imagesGenerated
        summary = [summary.trim(), `Orbit generated ${count} ${count === 1 ? 'image' : 'images'} during this run.`]
          .filter(Boolean)
          .join('\n\n')
      }
      console.log(`[resident] summary canvas=${canvasId} ${summary.replace(/\s+/g, ' ').trim().slice(0, 500)}`)
      actions.agentSummary(canvasId, actor, summary)
      /* the agent's answer in the Agents tab's chat, beside the prompt */
      await actions.recordWorkReply(
        canvasId,
        { cardIds: cards.map((c) => c.id), feedbackIds: claimed.map((f) => f.id) },
        summary,
        target.label,
      )
    }
    if (canceled()) return 'ran'
    if (finished && !blockedWebsiteAccess && !noMutation && !unverifiedMutation) {
      // recordWorkReply trims and bounds the public answer. Keep exactly what the person saw.
      // A storage failure must never requeue already applied canvas writes.
      const reply = (cards[0] ?? claimed[0])?.reply
      if (summary.trim() && reply)
        await commitSession?.(reply).catch((error: unknown) => console.error('[orbit] could not save session', error))
      for (const f of claimed) await actions.completeTaskFeedback(canvasId, f.id)
      await settleComments(canvasId, comments, actor, { ok: true, summary }, runState)
      /* a card moves to the next agent in its pipeline, or finishes here */
      for (const c of cards) await actions.advanceCard(canvasId, c.id, actor)
    } else {
      let reason: string
      if (staleAccount) {
        reason =
          accountError ??
          `${target.label} turned down the connected account. Reconnect it in Settings → Orbit, then retry.${blockedWebsiteAccess ? ` ${blockedWebsiteAccess}` : ''}`
      } else if (unavailableModel) {
        reason = `${target.label} is not available on your connected account yet. Pick another model in Settings, then retry.`
      } else if (blockedWebsiteAccess) {
        reason = blockedWebsiteAccess
      } else if (refused) {
        reason = `${roleDisplayName(role)} could not take this request. Retry when you are ready.`
      } else if (crashed) {
        reason = tondoReason ?? crashReason(roleDisplayName(role), target.label, crashDetail)
        if (crashDetail)
          console.log(
            `[resident] crash detail canvas=${canvasId} provider=${target.provider} ${failureDetail(crashDetail)}`,
          )
      } else if (exhausted) {
        reason = `${roleDisplayName(role)} hit its limit before the work was done. Anything it made is still on the canvas; retry to have it continue.`
      } else if (noMutation) {
        reason = `${roleDisplayName(role)} finished without changing a frame or a token. Retry when you are ready.`
      } else {
        reason = `${roleDisplayName(role)} changed a frame but could not verify it. Retry when you are ready.`
      }
      for (const f of claimed) await actions.failTaskFeedback(canvasId, f.id, reason)
      await settleComments(canvasId, comments, actor, { ok: false, reason }, runState)
      for (const c of cards) {
        await actions.failCard(canvasId, c.id, reason)
      }
    }
  } finally {
    sendSignals()
    checks.delete(stopCheck)
    if (checks.size === 0) stopChecks.delete(canvasId)
    clearInterval(heartbeat)
    /* clear the status — this completes the agent's task in the panel */
    await actions.setAgentStatus(canvasId, actor, '', { frameId: null })
  }
  return 'ran'
}
