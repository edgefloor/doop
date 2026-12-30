# Orbit workspaces

## Managed execution

[Deployment and rollback](../self-hosting.md#managed-orbit-workspaces) cover the default gVisor runtime and the trusted Docker Desktop test option. The app maps authenticated users to a fixed worker. Only the interactive sender of the original conversation or an eligible native recovery can activate the workspace. No job chooses a worker, runtime, network, image or mount. A failed worker cannot fall back to direct execution.

The [execution manager](../../workers/orbit/manager.ts) creates a lease on first tool use. The worker keys private files by user, team, canvas and original card. Each lease starts a fresh non-root, read-only container with loopback networking, a bounded writable /work and temporary storage. RPC uses standard input and output. A private, authenticated HTTP service carries requests between Tondo and the worker. The guest receives neither the application environment nor credentials. Treat all generated files, terminal output and downloads as untrusted. Never extract an archive into a trusted directory.

The worker streams a bounded tar into a private staging file and computes a SHA-256 digest. It flushes the file and directory before updating the SQLite pointer, size and file list together. A failed save leaves the previous checkpoint addressable. Startup removes unfinished and unreferenced generations for known workspaces. A restore checks the stored digest before accepting commands. Older archives get their first checksum on the next save or verified offline copy. SQLite also stores ownership, usage and blocked accounts. The worker never unpacks guest archives. Native Orbit saves before model turns when no process remains pending. Managed CLIs save between settled workspace operations. After five minutes without a workspace operation following a successful save, Tondo releases the container and its slot. The next tool call checks access and reopens the existing files. Uncollected process results prevent idle suspension. Stop or interruption can lose changes since the last checkpoint. Browser state and running processes are disposable. The worker reaps labeled containers on startup. If its service is down, restore it promptly and inspect leftover guests on the engine.

Users can stop or delete their environments. Current durable edit permission and matching team are also required to list and download. Administrators can inspect usage, stop and delete environments and block or restore a user's access on a worker. Administrators can change per-account concurrency and workspace limits within the worker totals. Lowering a limit preserves active leases and saved files. A blocked account cannot open a workspace even if it has never run a command. Admin views omit file names and do not grant downloads. Removing or changing the worker assignment requires changing the deployment configuration. Revocations are local to the worker. Protect the worker store, provider volumes and database backups separately.

The admin view shows available CPUs, free memory and disk as reported by the controller, queue length and recent activity. SQLite retains up to 10,000 events within the retention period, including quota changes and the actor behind manual actions. The dashboard shows the latest 100. Owners see up to 50 events for their own visible environments without administrator identities. Deleting files preserves the administration history.

| Setting               | Default | Scope                                                            |
| --------------------- | ------: | ---------------------------------------------------------------- |
| ORBIT_SLOTS           |       2 | Concurrent containers per worker                                 |
| ORBIT_PER_USER        |       1 | Concurrent containers per account                                |
| ORBIT_CPUS            |       1 | CPUs per guest                                                   |
| ORBIT_MEMORY_MB       |    2048 | MiB per guest                                                    |
| ORBIT_STORAGE_MB      |     256 | MiB each for /work and the saved archive, including tar overhead |
| ORBIT_WORKSPACES      |     200 | Total saved and active workspaces                                |
| ORBIT_USER_WORKSPACES |      20 | Workspaces per account                                           |
| ORBIT_RETENTION_DAYS  |      30 | Inactive retention, checked hourly                               |
| ORBIT_MAX_MINUTES     |      30 | Lease lifetime including queue time                              |

Dispatch rotates eligible users and preserves request order per user. Tondo renews leases every 15 seconds and the worker reclaims them after 60 seconds without renewal. Provision disk space for the archive count times the limit, active partial copies, images and metadata. No external guest networking or automatic migration between stores is provided.

## Trusted direct execution

[Enable direct host tools](../self-hosting.md#direct-host-tools-for-orbit) on the existing Tondo server. The server runs commands as its own Unix user. A Proxmox guest can use the tools and network routes available inside that guest. A Compose installation uses the application container. Neither needs another VM, daemon or network proxy.

### Execution

The [card routes](../../server/routes/cards.ts) supply the signed-in sender. [Host access](../../server/orbit/hostAccess.ts) requires a matching operator, requester and original card owner. The interactive submission or reply carries the grant in memory. Only an authenticated host checkpoint can restore access automatically after a restart. Comments, automations, ordinary queued jobs and retries by another editor cannot inherit a grant.

The [native Orbit session](../../server/resident/session.ts) binds [workspace tools](../../server/resident/workspace.ts) alongside existing canvas tools for that run. It keeps the same model, conversation and deadline. The desktop relay and external MCP clients do not receive these shell tools. On an authorized run, QuickJS scripts can call the same workspace tools as the model. The public Tondo API exposes no general shell endpoint.

[HostWorkspace](../../server/orbit/hostWorkspace.ts) creates a directory on first use. Its name is a digest of the account, workspace, canvas and root card IDs. The directory is also the command's home. Child processes receive the service PATH, a locale, the module search path and the local Chrome path when available. They can still read whatever the service account can read. Run only on a trusted installation.

- Orbit orders work per canvas. Different canvases can work concurrently. Each server process allows eight active commands and two live workspace browsers. A new command or browser that would exceed either limit fails before launch. The model can still poll, stop or collect existing work. A workspace can keep up to 64 uncollected command handles.
- Shell commands can receive stdin, run in the background and report exit status. Polling drains new output from stdout and stderr. For more than 16,000 characters, it returns the first and last 8,000 with the omitted count. Each command logs the first 4 MiB to disk. Logs and files remain on disk. Check storage with `du -sh` on the configured directory and remove obsolete directories while the service is stopped. There is no automatic expiration.
- A vision model can inspect images and a dedicated Chromium tab. The browser can navigate to workspace files, loopback servers and LAN sites. Only the current run keeps browser state. The canvas renderer has its own browser and network rules.
- Tondo file downloads use the requester's file scope. Asset uploads use the canvas asset limits and return public URLs. For a local font, pass `kind="font"` to `workspace_upload` to use the canvas font uploader and its validation. Frame imports go through the canvas dispatcher. Replacement requires the revision returned by the frame read. Only a render of the saved canvas frame satisfies visual verification.
- Stop, the deadline and graceful shutdown cancel tracked work. Cleanup closes Chromium, signals command process groups and escalates after a grace period. A detached daemon that creates its own process group can escape cleanup. A hard crash can leave processes or partial files behind. Check the workspace and saved frame versions before retrying.

## Tool discovery and scripts

The [run registry](../../server/resident/toolRegistry.ts) combines the filtered canvas tools with any granted workspace tools. [Discovery](../../server/resident/toolDiscovery.ts) offers up to eight named tools or four keyword matches per call. A run keeps the names from successful lookups across context compaction and restart. Each registry resolves these names against the current grant. A lookup changes the declarations the model sees. Each execution still checks live access.

With Code Mode enabled, the worker can inspect its own tool descriptions and signatures. Calls execute in order. A program has 60 seconds, 24 calls including signature lookups, a 32 MiB heap and a 24,000-character text result limit. Render and workspace tools attach up to 12 images totaling at most 8 MiB of base64 data per program. The worker receives metadata and text. Pixel data stays outside script storage and restart checkpoints.

An oversized capture cannot clear a pending visual check. A failed program discards its images and reverses the checks they earned. Existing edits remain. Programs can mutate state, so a restart during execution requires reconciliation. Discovery alone is safe to repeat.

## Model capabilities

Native ChatGPT runs look up the exact model ID in the requester's catalog once per attempt, including after recovery. With the built-in catalog and Responses endpoints, Orbit sends the model's `model_messages.instructions_template` as a separate developer message before Tondo's runtime rules and the conversation. A missing or null template falls back to `base_instructions`. An explicit empty template disables that fallback. Orbit skips malformed templates and templates longer than 65,536 characters.

The template stays in memory across tool turns. Orbit excludes it from the model picker, saved exchanges, checkpoints and tool-free summaries. The server logs a short SHA-256 fingerprint in `modelInstructions`, `none` for no usable template or `unavailable` for a failed lookup. Overriding either endpoint disables provider instructions. A failed lookup leaves the selected model, reasoning effort and direct tools available.

Only interactive host runs can use provider-hosted live search when the model advertises it, including image search when supported. Search calls stay in the model conversation for the run. They do not execute in the workspace.

Orbit uses the reported context window and token usage to summarize older tool exchanges before the next request. Separate byte limits bound retained text and images even when the provider omits token counts.

## Operational data

The server assigns a random diagnostic ID to each resident attempt. The worker records that ID on queue, startup and release. It never grants access or determines workspace identity. Only the administrator history includes the ID. The [diagnostic export](../../server/orbit/diagnostics.ts) includes up to 100 recent attempts on the serving process, with up to 200 events per attempt. It excludes attempts older than 24 hours. Restarting clears the export. Events include elapsed time, execution path, model capability flags, tool names, error indicators and outcome counts. They omit instructions, user text, tool arguments, tool results, credentials, file paths and steering handles.

Managed workers negotiate a newline-delimited response. Codex reports turn start and tool completion, and only explicitly marked public commentary can enter task activity. The dispatcher supplies frame effects through the existing MCP calls. A blank heartbeat line keeps idle HTTP connections open. It never advances the visible run. The server requires a complete terminal result and treats a truncated stream as a failure. The Codex parser bounds individual events and total output separately so that a screenshot can exceed the old aggregate limit. Other CLIs return their final answer and use MCP tool activity during a run.

For a managed CLI follow-up, Tondo loads the same bounded public transcript as native Orbit, scoped to the requester, workspace, canvas, task, agent and provider. It passes accepted exchanges as user context, followed by the new request and current frame metadata. A fresh CLI invocation receives no provider scratch state, prior tool output or steering capability. Only the verified, published reply is committed.

## Native run recovery

[Active attempts](../../server/resident/liveRun.ts) bind a random handle to one canvas and authenticated requester. The editor uses it for **Steer**. The server persists each correction under a request ID, interrupts only generation, and drains corrections before another decision. Started tools settle and unsent calls receive skipped results. The attempt closes before publication. The handle expires on restart or retry.

[Private checkpoints](../../server/resident/checkpoint.ts) live on the task or feedback row. They can contain source files, command output, provider inputs, tool results and script state. Protect database backups accordingly. The editor receives the person's corrections, never the checkpoint. The server omits model thinking blocks and media result blocks, saves the changed frame versions and pending verification, and records the next batch's IDs before dispatch. Ordinary completion, Stop, stage handoff and nonrecoverable failures clear the checkpoint. A restart pause or exhausted model transport retries retain it for manual retry. A manual retry checks the current sender and execution scope again.

Orbit discards partial Responses streams. After three minutes without new response events, it closes the reader. Keepalives do not extend this window. Orbit can retry generation twice within the original run deadline before pausing. Previously dispatched tools are outside this retry loop.

[Boot recovery](../../server/db/persist.ts) returns safe checkpoints to the resident queue once, including interrupted read-only batches. A host checkpoint needs the same configured operator. Before resuming, Orbit checks the original requester, payer, canvas, workspace, agent, stage, card or reply, model and host path. If the run used a working directory, it must still exist. A changed connection or unavailable workspace pauses the task and retains the checkpoint. A lost lease or failed remote checkpoint interrupts generation and leaves the last durable native checkpoint for explicit review and retry. Recovery cannot switch a native run to a desktop harness.

A batch that might have made changes or a command with an uncollected result requires manual review. On retry, Orbit retires pending call IDs and warns the model about uncertain outcomes. It never dispatches a stored tool batch. A model can still propose the same operation under a new ID. Check external effects and the workspace logs first. Browser sessions and process handles cannot be restored.

[Recent activity](../../server/orbit/activity.ts) uses the existing task and feedback room messages. Each update replaces an ordered window of up to 20 entries and 6,000 characters, with up to 1,600 characters per entry. An authenticated reconnect gets the current window in the room snapshot. Checkpoints and completion persist the window, so a crash can lose the newest live updates. Guests receive no task history. Only public Responses messages marked `commentary` and tool status updates enter this window. The current draft size updates shared presence at most once every two seconds per tool without filling activity history. Named frame actions link to validated frames in this canvas. Script actions use the same tool events as direct work. For a rendered document the cursor can follow a local change point, including one-shot updates. Work without a frame target releases the previous frame. Private reasoning, tool arguments, raw outputs and draft answers are excluded.

[Compaction](../../server/resident/compact.ts) summarizes older tool exchanges with a separate request to the selected model. The latest exchange, user corrections and retired call IDs survive. If summarization fails, Orbit keeps bounded text excerpts. Tool summaries stay private. The accepted conversation retains only published text and excerpts of older published exchanges. Orbit saves completed tool results before starting a summary so a restart can repeat the summary safely.
