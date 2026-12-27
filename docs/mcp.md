# MCP and the agent API

[← Tondo](../README.md)

[AI connections](connections.md) · [Agent keys](#headless-agents-agent-keys) · [Tool list](#mcp-tools) · [HTTP routes](#rest-api)

## Agent auth (MCP OAuth)

The `/mcp` endpoint requires OAuth. Adding the server in Claude Code / Codex triggers
the standard MCP OAuth flow: a browser window opens, you sign in to Tondo and approve,
and the client stores a bearer token. Every tool call then carries your identity —
agent tasks show "for ⟨you⟩" in the Agents panel, and presence tooltips name the owner.
Unauthenticated calls get a 401 whose `WWW-Authenticate` header points at
`/.well-known/oauth-protected-resource/mcp` and asks for `openid profile email offline_access`
(so clients get refresh tokens); that is what kicks off the flow. The approval screen lives at
`/oauth/consent`. Dynamic client registration is enabled, so no manual client setup.
`ping` and `resources/list`/`resources/read` answer without a token, and a banned account's
agents get a 403 even with a valid one.

The MCP server accepts JSON over HTTP at `/mcp`. Set `BETTER_AUTH_URL` to your public origin in production so the browser can return to the correct server.

### Headless agents (agent keys)

The OAuth flow above assumes a human at a browser to approve the connection. A headless client — a
Mastra workflow, n8n, CI, any server-side agent framework — authenticates with an **agent key**
instead: mint one under **AI connections → Developer keys** and send it as a bearer header. The key acts as
your account (same canvas access, same attribution) and is checked on every request, so revoking it
in AI connections cuts the agent off immediately.

```json
{
  "mcpServers": {
    "tondo": {
      "type": "http",
      "url": "http://localhost:4300/mcp",
      "headers": { "Authorization": "Bearer dpk_…" }
    }
  }
}
```

Then tell the agent something like:

> Work on canvas `<canvas-id>` (shown in the top bar). Call `get_canvas` to see the existing frames.
> To design, create a frame with `create_frame`, then stream the design into it with `append_frame_html`
> one complete section at a time, roughly 1–4 KB per chunk (`start=true` on the first, `done=true` on the last) so people watch it
> build up live. Complete HTML with inline CSS. After finishing, call `get_frame_screenshot` to see it,
> fix what looks wrong, and re-check. Pick an `agent_name` and reuse it on every call.

Screenshots render in your system Chrome/Chromium via `puppeteer-core` (set `CHROME_PATH` if it isn't
auto-detected). Humans can hit the same renderer at `GET /api/frames/:id/screenshot.png?scale=2`.
For website viewing/imports, setting `CONTEXT_DEV_API_KEY` makes Context.dev acquire the rendered
HTML while Tondo still sanitizes it and renders the preview locally; without the key, Tondo navigates
to the public page directly in Chromium.

### How streaming looks (server-side smoothing)

Agent HTML lands in the store immediately, but viewers see it through a **typewriter reveal**: the server
broadcasts the accumulated HTML in 80 ms ticks at about 8,000 chars/s, with every reveal lasting between
2.5 s and 5 s,
so even an agent that sends few large chunks — or a one-shot `set_frame_html` / `create_frame` with
full HTML — plays back as a smooth live stream. Mid-reveal HTML is _healed_ before broadcast: a trailing
half-written tag is dropped, an unclosed `<script>` is cut (never run half-written JS), and an unclosed
`<style>` is closed so content paints instead of blanking. Human edits from the inspector bypass the
reveal (and a human html edit cancels any open reveal — the human takes over).

While a stream/reveal is open the frame gets a pulsing dashed border and a "✦ <agent> is designing…"
chip; "finished designing" logs when the reveal completes. A stale stream auto-closes after 30s.
There is also a REST equivalent: `POST /api/frames/:id/append` with `{ html_chunk, start?, done? }`;
the author is always the signed-in user.

### How agents learn the workflow

Agents receive guidance at three points during a session.

1. **Server `instructions`** at MCP initialize — a compact contract: load the guide, get context
   first, stream designs, review with screenshots, keep one `agent_name`.
2. **`get_guide` tool** — the deep playbook (mandatory review checkpoints, streaming workflow,
   frame sizing, design-quality doctrine, multiplayer etiquette), loaded once per session and
   re-loadable after context compaction. Source: `server/guide.ts`.
3. **Result nudges** — `create_frame` / `set_frame_html` / final `append_frame_html` results tell
   the agent it hasn't _seen_ its design yet and to call `get_frame_screenshot` before moving on.
   Other results remind an agent to read canvas style guides it hasn't opened, to announce itself
   with `set_status`, and point out HTML that arrived escaped; open human feedback rides along too.

The main `get_guide` topic is `tondo-instructions`, covering human feedback, the design brief, images,
style guides and memory, redesigns, prototypes and exporting; extensions such as Linear add their
own lines. Orbit gets the same text in its system prompt and most of the same
tools; `tests/agentToolParity.test.ts` lists the MCP tools it does not have yet.

### MCP tools

The client can discover tools with `tools/list`. The available tools depend on the enabled integrations.
See [MCP registration](../server/mcp.ts) and the [Linear extension](../server/linear/extension.ts).

| Tool                     | What it does                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `get_guide`              | The agent playbook — agents are instructed to load this first                                                       |
| `set_status`             | Broadcast a one-line "what I'm working on" — shown live in the working-now strip, avatar tooltip, and activity feed |
| `get_profile`            | The Tondo account this connection is signed in as                                                                   |
| **Canvases**             |                                                                                                                     |
| `list_canvases`          | List the canvases you can open, including workspace canvases                                                        |
| `create_canvas`          | Create a canvas (optionally in a workspace), returns its shareable id                                               |
| `get_canvas`             | Canvas layout: every frame's position/size/meta                                                                     |
| `update_canvas`          | Rename a canvas                                                                                                     |
| `set_canvas_pages`       | Create, rename, reorder or delete canvas pages                                                                      |
| `set_page_background`    | Paint one page's canvas a color of its own, or clear it back to the theme paper                                     |
| **Frames**               |                                                                                                                     |
| `create_frame`           | Add a frame with HTML (auto-placed if no x/y)                                                                       |
| `get_frame`              | Read a frame including its HTML                                                                                     |
| `append_frame_html`      | **Stream** a design in chunks (`start=true` first, `done=true` last) — viewers watch it build up                    |
| `set_frame_html`         | Replace a frame's design in one shot — renders live for everyone                                                    |
| `edit_frame_html`        | Targeted exact find/replace in a frame's HTML — morphs into the render in place                                     |
| `update_frame`           | Rename / move / resize a frame                                                                                      |
| `delete_frame`           | Remove a frame                                                                                                      |
| `list_frame_versions`    | Earlier states of a frame, newest first, with author and time                                                       |
| `get_frame_version`      | Read a prior frame version without restoring it. Follow `next_offset` for long documents.                           |
| `restore_frame_version`  | Put a frame back to an earlier state; the replaced design is kept as a version                                      |
| `get_frame_screenshot`   | Render the frame as a JPEG so the agent can inspect it and refine the design                                        |
| `export_frame`           | PNG/JPG URLs that re-render when the design changes, or a vector PDF                                                |
| **Prototypes**           |                                                                                                                     |
| `get_prototype`          | Each page's flow start and every interaction (trigger, action, target), flagging links to missing frames            |
| `set_prototype_start`    | Choose the frame a page's clickable prototype starts on                                                             |
| **Collaboration**        |                                                                                                                     |
| `get_feedback`           | Fetch & claim open human feedback requests — for agents whose job is to poll the canvas periodically                |
| `get_comments`           | Read element and canvas comments with their replies, optionally filtered by frame or resolution state, no claiming  |
| `reply_to_comment`       | Reply inside an element-comment thread; `@mention` of a resident role is metered like a browser comment             |
| `resolve_comment`        | Resolve an element-comment thread; resolving an `@mention` thread records the exchange in canvas Memory             |
| `report_issue`           | Report a tool failure or missing capability to the instance admins                                                  |
| `share_feedback`         | Share suggestions and feedback with the instance admins                                                             |
| **Design memory**        |                                                                                                                     |
| `list_guidelines`        | List a canvas's style guides (brand rules, style recipes) with one-line summaries                                   |
| `get_orbit_instructions` | Read project or organization guidance for a canvas with [shared context](orbit-context.md)                          |
| `get_guidelines`         | Read one style guide in full — the rules every frame on the canvas must follow                                      |
| `set_guidelines`         | Write or revise a style guide (versioned, with history)                                                             |
| `save_decision`          | Record a design decision so later agents don't re-litigate it; feeds the distiller                                  |
| **Assets & inspiration** |                                                                                                                     |
| `search_images`          | Stock photo search (Pexels) — returns thumbnails the agent picks from                                               |
| `search_icons`           | 200,000+ open-source icons (Iconify) as hotlinkable SVGs                                                            |
| `search_logos`           | Real company logos by brand name or domain (Brandfetch, vector marks)                                               |
| `list_backgrounds`       | Curated hero/section/bento backgrounds (glows, grainy meshes, aurora, painterly) as thumbnails                      |
| `search_inspiration`     | Curated live landing pages with style, color, fonts and sections (One Page Love)                                    |
| `generate_image`         | Generate an image with the model the user picked in Settings (GPT Image, Nano Banana or Seedream) → asset URL       |
| `upload_asset`           | Store your own file — from a URL, a one-time local-file upload URL, or inline base64                                |
| **Web**                  |                                                                                                                     |
| `view_website`           | Inspect one public page read-only; returns a desktop screenshot and visible text without changing the canvas        |
| `import_webpage`         | Import one public URL onto a canvas as an editable HTML snapshot/frame                                              |
| **Linear**               |                                                                                                                     |
| `list_linear_issues`     | List tickets through the user's Linear connection (open, most recently updated first)                               |
| `get_linear_issue`       | Read a Linear ticket and its description by UUID or identifier                                                      |

Mutating tools accept `agent_name`; the agent then appears in the presence stack (pulsing square avatar),
gets an "editing" ring + chip on the frame it touched, and its actions land in the activity feed. Agents
expire from presence after ~20s of inactivity (~60s while they have a posted status, since a status
usually means the agent is thinking between tool calls).

Agent-to-human ownership comes from the OAuth token: the bearer token identifies who approved
the connection, and that user shows up as the agent's owner in tasks and presence.

### Live task narration

Agents are steered (instructions + guide) to call `set_status` with a one-line, present-tense summary
when they start a task and whenever their focus shifts — e.g. _"Sketching a mobile onboarding flow"_.
Statuses appear in a floating **working-now strip** at the top-left of the canvas, beside the tool rail
(at the bottom on phones; on screens 1180px and wider the top-bar presence pill shows them instead), in
the presence avatar tooltip, and as an activity feed entry, so you always know what
each agent is doing even while it's silently thinking. An empty string clears the status; it also
expires with the agent's presence.

Every status also becomes a **task**: posting a new status completes the previous one, clearing (or
going silent) ends the open task. Agents that never call `set_status` still show up: the server
infers a task from what they visibly do (_"Designing 'Hero'"_, italicized in the panel), closes it
when the stream finishes, and nudges them in tool results to start announcing — so the panel works
even for sessions that connected before the tool existed or skipped the guide. The **Agents** tab of
the side panel shows the history per agent (active task pulsing with a running duration, finished
ones checked off with how long they took, failed cards with **Retry**), Cursor-agent-panel style,
above the composer that queues new cards (with a model and effort picker and image attachments);
**Activity** is the raw event feed. Task history survives agents leaving and is sent to late joiners.

### Steering agents: feedback on tasks

In the app, people steer agents with [comments](canvas.md#comments-imports-and-exports): `@mention` a role
on the element in question. For scripts and integrations, `POST /api/tasks/:id/feedback` with
`{ text }` leaves a note on a task (the signed-in user is the author; it counts as one Orbit
task, so it can return `403 resident_limit`).

Each note becomes an **open request on the canvas** — a work item, not mail for the agent whose
task it was. MCP is pull-based, so delivery rides the result-nudge layer: the **next identified
agent call** on the canvas that supports feedback delivery (carrying an `agent_name`, whoever it is) returns a
`HUMAN FEEDBACK` block quoting the note, saying whose work it concerns, and instructing the agent
to address it before continuing — including editing another agent's frame (a human request
overrides the don't-touch etiquette). Each note is claimed exactly once.

Agents don't linger waiting for replies — sessions end when their work ends. Open requests simply
wait for the next agent to show up: the original agent in a later session, a different agent
already on the canvas, or a fresh one you spawn (_"check in on canvas ⟨id⟩"_). For a dedicated
caretaker, point an agent at `get_feedback` — a non-blocking fetch-and-claim designed for a
"check the canvas every few minutes, address whatever humans requested" loop.

### Element comments through MCP

Call `get_comments({ canvas_id })` to read the canvas's retained element comments and replies
(up to 100 entries, newest first). Each entry includes its ID, frame ID, author, text, timestamp,
CSS selector, HTML snippet, and any claim, failure, or resolution metadata. Replies carry a
`parentId` pointing to their root comment.

Pass `frame_id` to read only comments on a frame belonging to that canvas, or
`include_resolved: false` to exclude resolved entries. Resolved entries are included by default
so conversation context remains available. An empty result is `[]`. The tool enforces the same
canvas access permissions as other MCP reads; optional `agent_name` announces presence.
It does not claim task feedback or comments, or mark anything resolved.

`reply_to_comment({ canvas_id, comment_id, text, agent_name })` adds a reply to a thread,
inheriting the root's element anchor. `resolve_comment({ canvas_id, comment_id, agent_name })`
closes it, and resolving an `@mention` thread also records the exchange in canvas Memory. Both
require the same canvas access as every other MCP tool. A reply whose text `@mentions` a resident
role spends one resident task from the account's allowance — the same free-tier meter that a board
card, an `@mention` comment, or task feedback consumes (`server/allowance.ts`); plain replies are
free. `resolve_comment` also costs nothing.

## REST API

The web app talks to the same REST API you can script against. It authenticates with the
better-auth session cookie (agents use [MCP](mcp.md) instead), and every route
applies the same canvas access rules. Route handlers live in
[`server/index.ts`](../server/index.ts) plus the routers it mounts.

| Prefix                                                      | What it covers                                                                                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/api/canvases`                                             | Canvases and their members, pages, flow start, guides, guidelines, cards, comments, imports, sync keys, assets, `export.pdf` |
| `/api/frames`                                               | Frames: edit, stream (`/append`), versions and restore, approval, comments, `screenshot.png`                                 |
| `/api/comments`, `/api/tasks`, `/api/feedback`              | Replies, resolve and retry; task feedback                                                                                    |
| `/api/workspaces`, `/api/billing`                           | Workspaces, people, roles, Stripe checkout                                                                                   |
| `/api/automations`, `/api/integrations`, `/api/webhooks`    | Automations, connected tools, outbound webhooks                                                                              |
| `/api/model-account`, `/api/image-model`, `/api/agent-keys` | Model accounts and their catalogs, the image model, agent keys                                                               |
| `/api/community`, `/api/admin`, `/api/notifications`        | The gallery, instance admin, comment-email preferences                                                                       |
| `/i/<frameId>.png`, `/a/<id>.<ext>`, `/u/<token>`           | Public live frame images, stored assets, single-use upload tickets (15 minutes, 5 MB)                                        |
| `/ingest/<key>`, `/stripe/webhook`, `/healthz`              | Design-sync captures, Stripe events, health check                                                                            |

The realtime protocol is plain JSON over `/ws`, one room per canvas; its message types are in
[`shared/types.ts`](../shared/types.ts).
