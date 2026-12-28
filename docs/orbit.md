# Orbit

[← Tondo](../README.md)

Orbit runs inside Tondo and as a [standalone agent and CLI](../packages/orbit/README.md). An external client such as [Codex](../README.md#connect-codex) runs separately and connects through MCP. Connecting a client does not configure Orbit.

## Choose who runs a task

The composer and Settings group connections by who runs the conversation.

- **Orbit models** let Orbit manage model calls, history and tool use with the selected model account or a self-hosted server configuration.
- **External agents** such as Claude Code and OpenCode run their own sessions. Tondo sends the task and exposes canvas tools. The desktop agent uses its own credentials. You can also start in an external client and connect it to [Tondo over MCP](architecture/mcp.md).

Choose a connection in the composer before sending. The selection applies to that task and its feedback. Comments and automations use the Settings default. A task queued for a disconnected desktop agent waits for that connection. The operator-managed Gemini cloud pilot always runs Gemini CLI.

## Start a task with Orbit

1. Open **Settings** and connect a model account. The options depend on the server configuration.
2. Open a canvas. Use **Ask Orbit** to describe a change, or mention `@orbit` in a comment on a specific element. If a custom agent already uses that handle, use `@designer`.
3. Watch the frame update on the canvas. Leave a follow-up in the same thread to refine the result.

For a first task, select a heading and ask Orbit to shorten it to six words while preserving the font and layout. Check that the heading changed and the rest of the frame stayed intact.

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

Ask Orbit to “find the logo I uploaded last week and put it in this header” or “use the hero image from our workspace.” Orbit and connected agents can use `list_files` and `read_file` with the same `scope`.

| Scope | Files available |
| --- | --- |
| `canvas` (default) | Uploads and imports on the current canvas |
| `account` | Your uploads on canvases you can still edit, plus your personal uploads on self-hosted servers |
| `workspace` | Files on canvases you can edit in the current workspace, including teammates’ uploads |

File access requires editor permission on the current canvas. Other canvases require ongoing edit rights through ownership, membership or an invitation. A share link alone does not make their files discoverable. Hosted searches stay in the current organization. Automations and runs without a requester use the current canvas only. Private brand uploads use their own permissions.

For an image from elsewhere, `copy_image_to_canvas` creates a separate copy visible to people on the destination canvas. The original stays in place. Listing and reading never create copies. File reads are chunked and capped at 5 MiB. Image copies use the destination’s upload limit.

## Self-hosted Code Mode

Set `TONDO_ORBIT_CODE_MODE=true` in the server environment and restart Tondo to let API models combine reads and edits in a local QuickJS worker. Docker Compose passes this setting through. For example, Orbit can find frames with a particular heading, update the matching HTML and check the results. Each edit takes effect individually, including when a later call fails.

Code Mode is off by default in Tondo. Direct tools remain available, including screenshots, imports and completion. Desktop and cloud harnesses keep their own tool loops. See the [Orbit package](../packages/orbit/README.md) for standalone operation, execution limits and the session API.

## Course reference runs

Record the exact model, reasoning effort, prompt, starting assets and expected edits for each exercise. Check the resulting design against those criteria. See the [sample exercise](../TONDO.md#first-course-exercise) for a complete MCP walkthrough.
