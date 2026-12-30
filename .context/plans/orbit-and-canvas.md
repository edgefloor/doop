# Orbit and the canvas after 0ace7193

In progress. Start with one self-hosted account. The investigation below describes the baseline at 0ace7193.
Verify the deployed revisions and enabled execution paths before attributing live behavior to this build.

## Integration status

- **Canvas.** A promoted frame keeps its preview until the current document confirms readiness. A failed
  handoff offers retry. The preview cache accounts for attached covers and pending decodes. Live frame
  surfaces still have their own estimated budget. Measure actual memory and repeated selections on iPhone.
- **Activity.** Managed Codex streams public commentary. Native and managed runs share activity and tool
  reporting. The editor clears disconnected cursors and distinguishes reconnecting from waiting for a model.
  The operator can inspect recent attempt timings in memory. Restarting the process clears that history.
- **iOS.** The app reads activity, guidance and frame links from both cards and replies. It preserves
  drafts and checks the current attempt before sending a correction. The dashboard and Live Activity
  delivery include running resident replies even after the original card closes. The server sends
  operational status to the Lock Screen and keeps commentary and guidance in chat. The on-device
  push, background, keyboard and gesture checks are still open. Frame comparison and restore are on web.
- **Durability and review.** Critical card and feedback transitions await storage. Claims use conditional
  writes. Chat keeps up to three reviews with up to 32 affected frames each. A versioned change can be
  compared and restored while its revision is current. Creation, deletion, metadata-only changes and
  conflicts still need separate recovery options. A scripted MCP test covers an unverified edit, restart,
  restore and rejection of a repeated restore. It does not simulate a crash between a frame write and its receipt.
- **Sessions.** Managed follow-ups reuse accepted conversation history. Native recovery and compaction retain
  discovered tools within the current grant. The managed CLI still runs ephemeral sessions without native
  in-flight steering. Compare actual provider capabilities before drawing conclusions about output quality.
- **Operations.** Worker draining, verified archives and offline backup and restore are implemented. The
  [self-hosting guide](../../docs/self-hosting.md#managed-orbit-workspaces) covers operation. Run the
  container restart and recovery drills on the target infrastructure before switching accounts.

## What should work end to end

Open a dense canvas on a phone. Pick an existing frame and ask Orbit to change one section. See the run start,
follow the actual changes, correct the request while it works, then leave the app. Return after a connection loss,
see which changes landed, compare the result with the original and restore just one change without losing a
collaborator's later edit. Repeat on the web with the same conversation.

Use this journey to decide what ships together. Keep the existing task, feedback, presence, version and workspace
systems. Add the missing information at the source and remove redundant derivations as each consumer switches over.
Orbit supplies tools and execution context. Creative decisions stay with the model.

## First release checks

- Record web, server, worker and iOS revisions separately. Identify the selected runner, model, effort, execution
  environment and available tools. A deployment of the app alone says nothing about the active worker or phone build.
- Use a disposable copy of the phone publishing flow and a second canvas with large photos, custom fonts and a long
  page. Capture a cold open, fit, zoom, selection, page switch, background and return. Keep private designs out of Git.
- Exercise an edit, a creation and an inspection-only request. Include an active correction, a disconnected viewer and
  a stopped run. Record timestamps for acceptance, dispatch, first public event, first visible change, first rendered
  check and completion. Mark events that don't apply. Use scripted providers for failure drills on a test deployment.
- Track the deployed result for each path as verified, failed with a reproduction, or untested. A Chromium run
  cannot close an iPhone Safari or native iOS issue.

## Start two independent tracks

### A. Keep the canvas stable through selection and editing

1. **Fix the handoff first.** [PreviewCover](../../src/components/StagePreview.tsx) drops the image even on a
   null bridge reply. The [runtime](../../src/frame-runtime/commands.ts) also reports readiness after a second
   of waiting. Distinguish ready, degraded and missing replies. Bind the response to the current document revision.
   Keep the last valid pixels during a slow load, show a recoverable failure if the runtime never starts, and
   prevent edits against content hidden by a stale cover. Test a delayed font, CSS background, broken image,
   missing reply, rapid A → B → A selection and a remote edit during promotion. Extending a timer cannot prove readiness.
2. **Measure the whole working set.** [Frame selection](../../src/hooks/use-frame-window.ts), [preview allocation](../../shared/stagePreview.ts)
   and [cache eviction](../../src/lib/stagePreviewCache.ts) have separate limits. Track unique resident images,
   attached covers, pending decodes, live documents and backing surfaces. Compare estimates with process memory
   on a real device. Account for selected, commented and streaming frames that compete for space. Avoid double
   counting an image moved from preview to cover.
3. **Change allocation where the trace shows pressure.** Prioritize the focused area, cancel obsolete requests,
   avoid repeatedly promoting and demoting at zoom boundaries, and evict off-screen resources before degrading
   visible frames. Reuse the [canvas benchmark](../../scripts/bench-canvas/index.ts) for desktop regressions.
   Check native Blitz rendering separately with the same designs.

**Exit check.** Screen recordings show no intervening blank, old revision or visible layout swap on selection.
After warm-up, repeat the journey ten times on the target iPhone. Report peak and settled memory, retained surfaces,
reloads and first usable frame time. Investigate growth across cycles. Require zero process reloads and no lost
selection, misplaced hit targets or blocked editing. Set numerical resource budgets from those measurements.

### B. Make one run understandable across every client

1. **Trace one attempt.** Use a non-authorizing correlation ID across the queue, model, workspace, tool calls,
   render and room delivery. Keep the existing steering handle private to its intended use. Capture durations,
   retry reasons, effective capabilities and event sequence. Exclude prompts, generated files, raw tool arguments,
   credentials and private reasoning. Make a redacted diagnostic export available to the operator.
2. **Close the managed runner gap.** [Managed Codex](../../server/managedHarnessWorker.ts) collects stdout
   and parses the final result on exit. Parse bounded public events incrementally, preserve cancellation and
   output limits, and route them through [existing activity](../../server/orbit/activity.ts). Keep the MCP
   execution path authoritative for frame effects. Avoid reporting a single tool twice. For providers with only
   final results, expose the real wait state and elapsed time.
3. **Connect activity to the editor.** Distinguish waiting for capacity, waiting for the model, running a tool,
   checking the result, retrying and needing human review. Keep a compact current action visible with chat closed.
   Show a cursor only with a real target. Release it during unrelated work. Following is optional and a user pan
   takes priority. Link a completed action to its frame even after reconnect.
4. **Bring the same controls to iOS.** [CanvasTask](../../ios/Tondo/Core/Models.swift) and the
   [tasks panel](../../ios/Tondo/NativeCanvasView.swift) currently expose basic status. Decode activity and
   corrections on tasks and replies, link to the right page and frame, and offer Steer, Stop and Retry according
   to live permissions and runner capabilities. Preserve drafts when an attempt ends. Reconcile Live Activities,
   foreground state and room snapshots. Check gestures, keyboard, interrupted transitions and Reduce Motion on device.

**Exit check.** A scripted run queues, waits, edits two frames through a script, receives a correction and reconnects.
Web and iOS agree on the latest action, frame and outcome. Each correction appears once. No fabricated progress,
double events, captured private output or camera jumps. A long model wait is distinguishable from a dead connection.

## Build on the attempt record

### C. Recover safely and let people review what changed

1. Audit task creation, feedback, claims, steering and final publication against
   [database-first package C](database-first.md#c-agent-tasks-and-feedback-large). Commit durable transitions before
   acknowledging them. Keep cursor movement transient. Race two claimants and inject a database failure at each boundary.
2. Capture the before and after revision IDs of committed frame mutations by attempt, including operations inside
   scripts that later fail. [Related frames](../../src/components/AgentChat.tsx) currently span retries and stages.
   Separate inspected, changed and visually checked revisions. Invalidate a check when a later edit lands.
3. On interruption, distinguish known committed writes from unknown external effects. Resume safe reads, reconcile
   saved revisions and require review for ambiguous effects. Simulate a stream truncation, restart after a write but
   before its receipt, worker loss, expired credentials and access revocation. Never replay a whole script blindly.
4. Put a change summary in chat. Start with before/after comparison and per-frame restore using existing versions.
   Make restore a new revision with a current-version check. Offer a separate copy on conflict. Handle creation,
   deletion and shared component changes explicitly before offering any bulk undo.

**Exit check.** Interrupt an edit to three frames, edit one independently, then retry. There is one copy of each
committed change, a visible explanation of unresolved work and a way to restore an uncontested frame. The independent
edit survives. A viewer cannot restore or inspect private run state.

### D. Decide how to deliver Codex-level execution

1. Inventory native Orbit, managed Codex and external Codex + Tondo MCP for the same account. Record actual model
   and effort, instruction source, tool exposure, image delivery, research access, filesystem scope, session
   continuity, compaction, steering and recovery. Keep the distinction between provider-hosted search and guest
   network access. The managed CLI currently uses ephemeral execution with native shell and web search disabled.
2. Use deterministic fixtures to trace one reference-heavy edit through discovery, script execution, screenshot,
   compaction, correction and retry. Verify that pixels reach the model, previously discovered tools can be used
   again under current grants, and the latest frame IDs, revisions and corrections survive. Address losses at the
   boundary where they happen. Reuse the registry and authorized workspace tools.
3. Compare the cost of maintaining native behavior with using the official Codex runtime for Codex-backed runs.
   Prototype only the missing session capabilities on the managed path. Require cancellation, reconnect, scoped
   execution and observable tool effects before changing the default. Keep other providers on the shared interfaces.
4. Once concrete gaps are fixed, run a blind comparison against external Codex + MCP on GPT-6.3 Astra High.
   The [existing relay](../../scripts/agent-eval/agents.ts) exercises a CLI path. Add a real native entry point
   and assert the actual runner before scoring. Use identical assets, access and time budgets or document the
   mismatch. Use the existing five briefs plus an edit to a supplied design and a multi-turn revision. Separate
   delivery failures from judgments about hierarchy, specificity, craft and fidelity to the brief. Repeat uncertain
   results before claiming parity. Avoid embedding examples, style recipes or benchmark-specific rules in Orbit.

**Exit check.** Every difference has a reproduction or a documented policy reason. Choose the simplest execution
path that meets the user journey. Report remaining quality gaps and time to first useful change separately.

## Before expanding beyond the self-host

### E. Operate the worker and prove recovery

Follow the [worker deployment guide](../../docs/self-hosting.md#managed-orbit-workspaces) on a dedicated Linux VM.
Verify the guest runtime and assignment before moving the test account. Keep the previous configuration available
for an explicit rollback. Never silently reroute a failed isolated run to the host.

- Use two disposable accounts to test queue fairness, quotas, cancellation, idle release, revoked access, workspace
  separation and credential separation. Confirm that blocked and deleted accounts cannot reopen saved work.
- Exercise a worker restart during a save, a full disk and an unavailable controller. Verify archive integrity,
  lease cleanup, user-visible errors and the operator's ability to identify the affected attempt.
- Restore a backup into a clean test environment. Check database revisions against workspace files and document
  what is disposable, how to reauthenticate each CLI and how to roll back without accepting writes in two places.

**Exit check.** A second operator can diagnose a queued or failed run, restore a saved workspace and perform the
rollback from the runbook. Defer fleet scheduling and automated account provisioning until usage warrants them.

## Delivery order

Start A1 and B1 independently. The Mac can run the iOS build and capture the device journey immediately. B2 and
B3 share event fixtures with B4. C1 can proceed alongside them. C2 needs attempt identity, and C3 and C4 depend on
durable mutation records. Start D1 with B1, then decide on D3 before investing in provider-specific session code.
E can run against an isolated test deployment throughout. Paid model comparisons and production migration are
separate decisions. This plan starts neither.
