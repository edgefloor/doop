# Orbit

[← Tondo](../README.md)

Orbit runs inside Tondo and as a [standalone agent and CLI](../packages/orbit/README.md). An external client such as [Codex](../README.md#connect-codex) runs separately and connects through MCP. Connecting a client does not configure Orbit.

## Choose who runs a task

The composer and Settings group connections by who runs the conversation.

- **Orbit models** let Orbit manage model calls, history and tool use with the selected model account or a self-hosted server configuration.
- **External agents** such as Claude Code and OpenCode run their own sessions. Tondo sends the task and exposes canvas tools. The desktop agent uses its own credentials. You can also start in an external client and connect it to [Tondo over MCP](architecture/mcp.md).

Choose a connection in the composer before sending. The selection applies to that task and its feedback. Comments and automations use the Settings default. A task queued for a disconnected desktop agent waits for that connection. The operator-managed Gemini cloud pilot always runs Gemini CLI.

With a ChatGPT subscription, native Orbit automatically loads the selected model’s base instructions from the built-in Codex service. Tondo supplies the canvas role, rules and available tools separately. If the profile is unavailable, Orbit keeps your chosen model and reasoning effort and proceeds with Tondo’s instructions. See [model capabilities](architecture/orbit-sandboxes.md#model-capabilities) for endpoint overrides and recovery.

On a single-operator self-host, you can [enable direct host tools](self-hosting.md#direct-host-tools-for-orbit) for one account. Native Orbit can then run scripts, inspect local or LAN pages in Chromium and reuse working files across replies.

## Start a task with Orbit

1. Open **Settings** and connect a model account. The options depend on the server configuration.
2. Open a canvas. Use **Ask Orbit** to describe a change, or mention `@orbit` in a comment on a specific element. If a custom agent already uses that handle, use `@designer`.
3. When the task finishes, choose **Reply** under the answer in the canvas chat to refine the result.

You can start without selecting a layer. Try “On the pricing page, shorten the heading above ‘Start Free Trial’ to six words. Keep the font and layout.” Orbit can search for the button text and inspect the frame to find the heading. If several frames use the same copy, include the frame name.

## Steer an active task

Choose **Steer** under your running Orbit card or follow-up. Send the correction in the composer. It appears in that exchange and uses the same task allowance. If the run has already ended, your draft stays available. A normal new prompt starts separate work.

Orbit interrupts an in-progress model response. It lets tools already running finish and skips the remaining calls from the old plan. A saved change remains on the canvas. Use **Stop** on a card to cancel its run.

## Follow progress

The chat shows tool activity and any public commentary the model sends through the Responses API. Open **Recent activity** to see earlier updates. Reconnecting restores the latest updates for each exchange. When you steer or retry a task, previous updates stay in the history. Models without public commentary still show tool activity.

## Long tasks and restarts

Orbit keeps recent tool results and uses the selected model to summarize older work when the context budget fills. This can add a model request and provider usage. The summary request has no tools. Older accepted conversations retain short excerpts of earlier corrections.

Orbit can resume an interrupted native card or reply once from its last safe checkpoint. It checks the original account, model and canvas again and requires fresh visual verification. A direct host run also needs the same configured operator and workspace. If the working directory is unavailable, restore it before retrying.

If the server lost contact with a command or stopped during an operation that could have changed something, Orbit pauses. Check the canvas, working files, command logs and any external or paid actions before choosing **Retry**. Orbit cannot reattach to processes or browser tabs. A command may still be running after a hard crash.

## Continue a task

Choose **Reply** on one of your completed exchanges and check the original task shown above the field. For example, send “Keep the wording, but make the heading quieter.” Replies continue the original task’s conversation, even when you reply to an earlier answer. Use the regular composer to start a separate task.

Press Escape or choose **Cancel reply** to return to your separate draft with its attachments intact. You need edit access to reply.

## Accounts and usage

In a Whop organization, each person connects their own model account. A sponsored seat covers Tondo access. Your model provider handles AI usage separately.

For self-hosting, the default `RESIDENT_TASK_LIMIT=0` requires a connected account from the first task. Operators who want to fund tasks can configure a server provider and a task allowance in [the environment template](../.env.example). Keep server-funded models disabled for [Whop deployments](../TONDO.md).

## Running Tondo without Orbit

Set `TONDO_ORBIT_ENABLED=false` and restart Tondo. Docker Compose passes this setting through.
A server distribution can also omit `packages/orbit` and retain `packages/model` for shared model features.
External MCP clients and connected desktop harnesses keep working. The composer hides API runners, and
queued work explicitly assigned to Orbit waits until it is available again.

## Conversation history

For a single card, Orbit saves the original request and accepted answer plus the last four accepted
follow-ups. Replies resume that conversation even after Tondo restarts. The thread belongs to the same
requester, workspace, canvas, task, agent and provider. Tondo stores the snapshot in its database and
deletes it with the canvas. Tool results, resolved attachments and sandbox data stay out of that snapshot.
Mixed requests, comments and automations start fresh.

## Prompt caching

Orbit keeps tools and instructions ahead of changing canvas context. It reuses a routing key across
tool calls, retries and replies. For OpenAI API keys, Azure and Mistral API calls, Tondo can also
route cards together for the same requester, workspace, canvas, agent and provider. Each card still
has its own history. ChatGPT and OpenRouter routing stays specific to the conversation.

Cache reuse depends on matching prompt prefixes and the provider’s limits. Orbit uses default
retention and sends no extra requests to warm a cache. When the provider reports usage, the
server logs token counts per turn. A missing cache count means the provider didn’t report it.

## Reusing files

Ask Orbit to “find the logo I uploaded last week and put it in this header” or “use the hero image from our workspace.” Orbit, Code Mode and connected MCP agents can search with `list_files` and inspect a result with `read_file` using the same `scope`.

| Scope              | Files available                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `canvas` (default) | Uploads and imports on the current canvas                                                      |
| `account`          | Your uploads on canvases you can still edit, plus your personal uploads on self-hosted servers |
| `workspace`        | Files on canvases you can edit in the current workspace, including teammates’ uploads          |

File access requires editor permission on the current canvas. Other canvases require ongoing edit rights through ownership, membership or an invitation. A share link alone does not make their files discoverable. Hosted searches stay in the current organization. Automations and runs without a requester use the current canvas only. Private brand uploads use their own permissions.

For example, to find a logo uploaded during the week of March 2, pass these arguments to `list_files`. MCP also needs the destination `canvas_id`.

```json
{
  "scope": "account",
  "query": "logo",
  "kind": "image",
  "uploaded_from": "2026-03-02",
  "uploaded_before": "2026-03-09"
}
```

You can combine any of the filters. `query` matches a literal substring of the stored description, ID, MIME type or extension, ignoring case (1–160 characters). The upload library doesn’t retain original filenames. If a logo has no description, try just the date range and `kind` (`image`, `font` or `stylesheet`). The start is inclusive and the end exclusive. Dates start at midnight UTC. For local times, use ISO timestamps with `Z` or a numeric offset and up to three fractional second digits.

Results show up to 20 matches, newest first. Compare the upload time, source canvas, MIME type, size in bytes and any description. For another page, repeat the scope and filters with `next_offset` as `offset` until it’s null. To inspect a file, pass its ID and scope to `read_file`. Reads are chunked and capped at 5 MiB.

Only files on this canvas include a URL for use in HTML. To use an image from elsewhere, pass its ID and scope to `copy_image_to_canvas` and use the returned URL. MCP also requires the destination `canvas_id` and your `agent_name` for the copy. The copy is visible to people on the destination canvas and counts against its upload limits. The original stays in place. Listing and reading never create copies.

## Tool discovery

Native Orbit starts with a small set of tools and a list of the other names available to this run. It calls `discover_tools` with exact names or a keyword search to load direct tool definitions on the next turn. It can rediscover them after context compaction. Provider-hosted search, desktop agents and external MCP clients keep their own tool interfaces.

## Self-hosted Code Mode

Set `TONDO_ORBIT_CODE_MODE=true` in the server environment to let Orbit combine calls in scripts. Docker Compose passes this setting through. Code Mode is off by default. After upgrading, rebuild the application image with the locked dependencies and platform binaries. The existing managed workspace settings still apply.

ChatGPT uses the V8 host shipped in `@openai/codex@0.180.0` when the model requests Code Mode or has no declared tool mode. Models declaring direct calls stay in direct mode. The V8 host needs no CLI sign-in. Scripts can inspect `ALL_TOOLS` for names, descriptions and signatures, print with `text(value)`, send additional output with `notify(value)` and yield to `wait`. Code Mode Only includes common signatures up front. Other providers use QuickJS.

On a streaming Responses connection, a completed call can start while the model is still responding. Draft arguments only update status. Frame reads appear in activity and leave the cursor in place. Frame writes move it.

For a live build, Orbit can create a frame with empty HTML and send sections with `append_frame_html` using the same canvas stream as MCP. A complete document can also arrive in a single call. For example, one script can create a frame, read its ID and capture the saved frame. The model receives the actual image alongside the script result. On an [authorized host run](self-hosting.md#direct-host-tools-for-orbit), the same script can also run commands and inspect files through the workspace tools. Enabling Code Mode alone gives no host access.

Each edit takes effect individually. If a program fails, its edits remain and Orbit requires a fresh check for discarded captures. Approval, paid image generation, website import and task completion require direct calls. See [execution limits](architecture/orbit-sandboxes.md#tool-discovery-and-scripts) and the [standalone Orbit package](../packages/orbit/README.md).

## Course reference runs

Record the exact model, reasoning effort, prompt, starting assets and expected edits for each exercise. Check the resulting design against those criteria. See the [sample exercise](../TONDO.md#first-course-exercise) for a complete MCP walkthrough.
