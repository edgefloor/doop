# Orbit workspaces on a trusted host

[Enable direct host tools](../self-hosting.md#direct-host-tools-for-orbit) on the existing Tondo server. The server runs commands as its own Unix user. A Proxmox guest can use the tools and network routes available inside that guest. A Compose installation uses the application container. Neither needs another VM, daemon or network proxy.

## Execution

The [card routes](../../server/routes/cards.ts) supply the signed-in sender. [Host access](../../server/orbit/hostAccess.ts) requires a matching operator, requester and original card owner. The interactive submission or reply carries the grant in memory. Only an authenticated host checkpoint can restore access automatically after a restart. Comments, automations, ordinary queued jobs and retries by another editor cannot inherit a grant.

The [native Orbit session](../../server/resident/session.ts) binds [workspace tools](../../server/resident/workspace.ts) alongside existing canvas tools for that run. It keeps the same model, conversation and deadline. The desktop relay, external MCP clients and QuickJS scripts do not receive shell tools. No HTTP endpoint accepts shell commands.

[HostWorkspace](../../server/orbit/hostWorkspace.ts) creates a directory on first use. Its name is a digest of the account, workspace, canvas and root card IDs. The directory is also the command's home. Child processes receive the service PATH, a locale, the module search path and the local Chrome path when available. They can still read whatever the service account can read. Run only on a trusted installation.

- One run at a time holds the host slot per server process. Ordinary canvas tasks can continue while another canvas holds it. Waiting honors Stop and the run deadline.
- Shell commands can receive stdin, run in the background and report exit status. Polling returns the last 16,000 characters of combined output. Each command writes a log of up to about 4 MiB. Logs and files remain on disk. Check storage with `du -sh` on the configured directory and remove obsolete directories while the service is stopped. There is no automatic expiration.
- A vision model can inspect images and a dedicated Chromium tab. The browser can navigate to workspace files, loopback servers and LAN sites. Only the current run keeps browser state. The canvas renderer has its own browser and network rules.
- Tondo file downloads use the requester's file scope. Uploads use the canvas asset limits and return public URLs. Frame imports go through the canvas dispatcher. Replacement requires the revision returned by the frame read. Only a render of the saved canvas frame satisfies visual verification.
- Stop, the deadline and graceful shutdown cancel tracked work. Cleanup closes Chromium, signals command process groups and escalates after a grace period. A detached daemon that creates its own process group can escape cleanup. A hard crash can leave processes or partial files behind. Check the workspace and saved frame versions before retrying.

## Boundaries for future work

Direct host execution is opt-in. The working directory and environment selection provide no security boundary. An isolated or remote implementation can replace the process, file and browser operations behind the workspace tools. An operator requesting isolation must explicitly select an available implementation. There is no isolated backend or automatic fallback today.

## Native run recovery

[Active attempts](../../server/resident/liveRun.ts) bind a random handle to one canvas and authenticated requester. The editor uses it for **Steer**. The server persists each correction under a request ID, interrupts only generation, and drains corrections before another decision. Started tools settle and unsent calls receive skipped results. The attempt closes before publication. The handle expires on restart or retry.

[Private checkpoints](../../server/resident/checkpoint.ts) live on the task or feedback row. They can contain source files, command output, provider inputs, tool results and script state. Protect database backups accordingly. The editor receives the person's corrections, never the checkpoint. The server omits model thinking blocks and media result blocks, saves the changed frame versions and pending verification, and records the next batch's IDs before dispatch. Ordinary completion, failure, Stop and stage handoff clear the checkpoint. A restart pause retains it for retry.

[Boot recovery](../../server/db/persist.ts) returns safe checkpoints to the resident queue once, including interrupted read-only batches. A host checkpoint needs the same configured operator. Before resuming, Orbit checks the original requester, payer, canvas, workspace, agent, stage, card or reply, model and host path. If the run used a working directory, it must still exist. A changed connection or unavailable workspace pauses the task and retains the checkpoint. Recovery cannot switch a native run to a desktop harness.

A batch that might have made changes or a command with an uncollected result requires manual review. On retry, Orbit retires pending call IDs and warns the model about uncertain outcomes. It never dispatches a stored tool batch. A model can still propose the same operation under a new ID. Check external effects and the workspace logs first. Browser sessions and process handles cannot be restored.

[Recent activity](../../server/orbit/activity.ts) uses the existing task and feedback room messages. Each update replaces an ordered window of up to 20 entries and 6,000 characters, with up to 1,600 characters per entry. An authenticated reconnect gets the current window in the room snapshot. Checkpoints and completion persist the window, so a crash can lose the newest live updates. Guests receive no task history. Only public Responses messages marked `commentary` and tool status updates enter this window. Private reasoning, tool arguments, raw outputs and draft answers are excluded.

[Compaction](../../server/resident/compact.ts) summarizes older tool exchanges with a separate request to the selected model. The latest exchange, user corrections and retired call IDs survive. If summarization fails, Orbit keeps bounded text excerpts. Tool summaries stay private. The accepted conversation retains only published text and excerpts of older published exchanges. Orbit saves completed tool results before starting a summary so a restart can repeat the summary safely.
