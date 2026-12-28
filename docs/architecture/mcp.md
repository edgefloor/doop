# MCP tools

Outside AI agents (Claude Code, Codex, Cursor, ChatGPT, a script) design on Tondo canvases through its MCP server,
which offers tools for canvases, frames, components, tokens, comments and assets. An agent's edits take
the same write path as a person's, so everyone on the canvas watches them land live, with the agent's face beside
them. See the [overview](README.md) for where this sits in the system and [data stores](data-stores.md) for where
its writes end up.

## How it works

### Connecting

Each HTTP request to `/mcp` builds a fresh server and discards it with the response. Tondo remembers the
client name by a hash of the credential and falls back to the registered OAuth application name.
When Glassray is enabled, recent calls belong to one server instance. Each call identifies its
own canvas directly or through a frame.

The app's Connect AI dialog walks a person through each client:

| Client                    | How it connects                                                           |
| ------------------------- | ------------------------------------------------------------------------- |
| Claude Code               | `claude mcp add` with the URL, then sign-in                               |
| Claude (web and desktop)  | A remote connector or the Claude Desktop extension                        |
| ChatGPT                   | A connector pointed at `/mcp`; frame previews render as cards in the chat |
| Codex                     | Run `codex mcp add tondo --url <origin>/mcp` and `codex mcp login tondo`  |
| Cursor                    | Cursor's install link, or the Cursor marketplace plugin                   |
| Any other MCP client      | The URL plus sign-in, or an agent key                                     |
| Headless (CI, n8n, ...)   | An agent key                                                              |
| A shell (the `tondo` CLI) | An agent key; frame HTML over `/api/v1`, every other tool over plain HTTP |

### Signing in

Both ways in lead to a Tondo account, and the agent then acts as that account:

- **Agent keys**, made and revoked in AI connections and sent as a bearer token. For scripts and CI, which cannot do a
  browser sign-in. A revoked key stops working on the next call.
- **OAuth sign-in**: the client opens Tondo in the person's browser, they sign in (and approve, when the client
  asks for consent), and the client gets a token it refreshes for about a month.

What the agent may do then follows the person's role on each canvas, exactly as in the browser: view, comment or
edit, share-link roles included. Someone with a view link connects an agent that can read but not write.

### What happens on a call

```mermaid
sequenceDiagram
  participant A as Agent
  participant M as MCP endpoint
  participant C as Canvas in memory
  participant D as Database
  participant P as People on the canvas
  A->>M: tool call with credential
  M->>M: check account, build a fresh server
  M->>C: load and hold the canvas
  M->>C: check role, run the tool as one transaction
  C-->>M: committed, or undone on error
  C->>P: broadcast frames, tokens, status
  C->>D: save the change, a moment later
  M-->>A: result, notes, human feedback
```

Most tool calls run in one transaction. If a call exceeds its work budget, the transaction rolls back.
A canvas actor commits each command as a whole. Inside `create_components`, a refused entry can be
skipped while the rest go ahead. Running out of work budget rejects the whole batch. On locally stored
canvases, `import_component` from a non-library canvas can keep completed components if a later one
fails. `update_library_everywhere` commits per canvas and multi-frame website imports commit per frame.
After a failure, check which items landed before retrying.

`create_component` creates a main from markup or an existing element. Other copies remain plain markup
until you replace them explicitly.

### Instructions and the guide

MCP sends shared canvas constraints and a short list of tools when clients connect.
`get_guide` provides optional reference material. Clients can request a specific topic directly.
The main topic (`tondo-instructions`) lists available topics and includes details of installed integrations.
The built-in agent and delegated harnesses can fetch component and prototype syntax with `get_markup_guide`.
Teams can specify a creative process in their own guidelines, roles or explicitly requested skills.

### Identity and presence

An outside agent is its **account plus its `agent_name`**, a name it passes on nearly every call. So two people's
"Claude" are two agents with their own presence and tasks, while one person's agent stays the same agent across
reconnects. Any call on a canvas shows the agent there like a person, with its face in the presence stack and in
the Agents panel; it drops off after a short silence. `set_status` puts a one-line "what I am doing" beside its
face and starts a task in its history.

### What comes back

MCP is pull-only: the server cannot interrupt an agent, so results carry notes that steer the next call:

- **Human feedback first.** Open feedback from people on the canvas is handed to the agent on its next write
  (and announced, without claiming it, on reads). This is how people steer an agent mid-task.
- **Reuse and token hints** after a frame write: a block written out several times that should be a component,
  colours the canvas already has as tokens, a product screen built without the component system.
- **Nudges**: check a screenshot after a frame write, read the canvas's style guides, set a status.

Screenshots come back only when asked for (`get_frame_screenshot`, `get_component_preview`). Errors are readable
text, never protocol errors, so the model can correct itself.

### Limits

Uploads, searches, image generation and imports are rate-limited per account per minute, and writes that embed
files in frame HTML (base64 data) are refused. Every refusal says what to do instead: wait a minute, upload the
file with `upload_asset`, connect Linear first.

### External harnesses and Orbit

An external client can connect directly to MCP. A desktop harness selected in Tondo receives its task and a
temporary set of canvas tools through the relay. The harness runs the conversation using its own credentials.
Tondo applies the same canvas checks to its calls and keeps the task outcome.

### The built-in Orbit

The [Orbit package](../../packages/orbit/README.md) runs model turns and manages its own sessions.
Set `TONDO_ORBIT_ENABLED=false` or omit the package to keep only external harnesses and MCP.
Tondo owns the queue, user permissions, billing and acceptance of canvas changes.

The [in-process adapter](../../server/resident/execTool.ts) binds tools to each task for Orbit and
the desktop relay. It checks the grant and current editor access on every call, including calls from
the optional local QuickJS sandbox. A task may read reference frames on other canvases the requester can view.
File reads default to the task canvas. Account and workspace scopes use the requester’s current permissions. Both paths support frame deletion, page backgrounds,
image uploads from public URLs and PNG or JPG export. MCP also supports local upload tickets, binary PDF
results and integration-specific operations. Standalone Orbit can use MCP with an explicit tool list.

## The tool catalogue

The server registers the tools below. Integration tools check the person's connection when called.
Nearly every tool also takes `agent_name`. **R** reads, **W** changes a canvas or other Tondo
state, **X** reaches outside Tondo (a third-party service, the person's connected account, or the Tondo team).

### Session and the Tondo team (4)

| Tool             | What it does                                                   | Kind |
| ---------------- | -------------------------------------------------------------- | ---- |
| `get_guide`      | Returns an optional guide topic                                | R    |
| `set_status`     | Shows what the agent is doing and starts a task in its history | W    |
| `report_issue`   | Tells the Tondo team where Tondo got in the way                | X    |
| `share_feedback` | Ideas, improvements and praise for the Tondo team              | X    |

### Canvases and pages (16)

| Tool                   | What it does                                                                   | Kind |
| ---------------------- | ------------------------------------------------------------------------------ | ---- |
| `list_canvases`        | Canvases this account can open                                                 | R    |
| `get_profile`          | The connected account's id and name                                            | R    |
| `list_folders`         | Workspace folders this account can open, with its role in each                 | R    |
| `create_canvas`        | Makes a canvas, personal, in a workspace, or in one of its folders             | W    |
| `update_canvas`        | Renames the canvas                                                             | W    |
| `duplicate_canvas`     | Copies a design using the dashboard’s access and placement rules               | W    |
| `move_canvas`          | Files a canvas in a folder or transfers it to a workspace or personal space    | W    |
| `delete_canvas`        | Deletes a canvas for good; takes its exact name as well as its id              | W    |
| `create_folder`        | Adds a workspace folder, or a subfolder under `parent_id`                      | W    |
| `update_folder`        | Renames a folder                                                               | W    |
| `delete_folder`        | Deletes a folder that holds no canvases or subfolders                          | W    |
| `get_canvas`           | Pages, frame summaries, components, tokens, fonts, guidelines, notes (no HTML) | R    |
| `set_canvas_pages`     | Saves the ordered page list: rename, reorder, delete                           | W    |
| `create_canvas_page`   | Adds an empty page                                                             | W    |
| `set_page_background`  | Sets or clears a page's paper colour                                           | W    |
| `set_canvas_thumbnail` | Picks the frame that previews the canvas                                       | W    |

### Frames (13)

Frames are HTML documents. A new design is created empty and streamed in a section per call; small changes are
find-and-replace edits. Agents see a component instance as a short `<tondo-use>` tag.

| Tool                    | What it does                                                           | Kind |
| ----------------------- | ---------------------------------------------------------------------- | ---- |
| `create_frame`          | Makes a frame, usually empty to stream into                            | W    |
| `append_frame_html`     | Streams a frame a section at a time while viewers watch it build       | W    |
| `list_frames`           | Search by page, name or copy, with optional numbered design previews   | R    |
| `get_frame`             | A frame's summary and HTML                                             | R    |
| `set_frame_html`        | Replaces the document, optionally guarded by `if_updated_at`           | W    |
| `edit_frame_html`       | Exact find-and-replace that must match once                            | W    |
| `update_frame`          | Renames, moves, resizes, rotates, locks, or moves it to another page   | W    |
| `set_frame_approval`    | Marks a frame ready for dev, or back to draft                          | W    |
| `inspect_frame`         | The rendered page's palette, fonts, element boxes and problems         | R    |
| `get_frame_screenshot`  | JPEG of the current design, from the image cache while it is unchanged | R    |
| `list_frame_versions`   | The frame's design history                                             | R    |
| `restore_frame_version` | Puts an earlier version back                                           | W    |
| `delete_frame`          | Deletes a frame                                                        | W    |

### Design tokens (4)

| Tool               | What it does                                                   | Kind |
| ------------------ | -------------------------------------------------------------- | ---- |
| `get_tokens`       | The canvas's tokens as JSON, CSS, Tailwind or markdown         | R    |
| `create_tokens`    | Adds typed tokens (colours, spacing, type, ...)                | W    |
| `set_tokens`       | Changes, renames or deletes tokens; renames follow into frames | W    |
| `set_token_themes` | Sets the theme list (light, dark, ...)                         | W    |

### Components and libraries (15)

The component system is being re-architected; these are its current tools. A workspace canvas can publish its
components as a library that other canvases of the workspace use.

| Tool                        | What it does                                                     | Kind |
| --------------------------- | ---------------------------------------------------------------- | ---- |
| `list_components`           | The canvas's components with usage and library links             | R    |
| `get_component`             | One component in full: template, CSS, props, revisions           | R    |
| `get_component_preview`     | PNG of a component, or a grid of its prop combinations           | R    |
| `create_component`          | Makes a component from new markup or from an existing element    | W    |
| `create_components`         | Makes several components in one call, later ones nesting earlier | W    |
| `update_component`          | Changes the main; instances follow                               | W    |
| `insert_instance`           | Places an instance in a frame                                    | W    |
| `update_instances`          | Sets props or overrides, resets or detaches instances            | W    |
| `delete_component`          | Deletes a component; instances keep their markup                 | W    |
| `restore_component`         | Brings a deleted component back                                  | W    |
| `restore_component_version` | Rolls the main back to an earlier revision                       | W    |
| `import_component`          | Uses a library component, or copies one from another canvas      | W    |
| `sync_component`            | Pulls waiting library updates                                    | W    |
| `publish_library`           | Publishes or withdraws this canvas's components in the library   | W    |
| `update_library_everywhere` | Pushes library updates to every canvas that uses it              | W    |

### Guidelines and decisions (4)

| Tool              | What it does                                  | Kind |
| ----------------- | --------------------------------------------- | ---- |
| `list_guidelines` | The canvas's style guides                     | R    |
| `get_guidelines`  | One style guide's text                        | R    |
| `set_guidelines`  | Writes or deletes a style guide               | W    |
| `save_decision`   | Records a design decision and why it was made | W    |

### Comments and human feedback (4)

| Tool               | What it does                                 | Kind |
| ------------------ | -------------------------------------------- | ---- |
| `get_comments`     | Comment threads with their anchors           | R    |
| `reply_to_comment` | Replies in a thread as the agent             | W    |
| `resolve_comment`  | Resolves a thread                            | W    |
| `get_feedback`     | Claims the open human feedback on the canvas | W    |

### GitHub imports (3)

| Tool               | What it does                                                  | Kind |
| ------------------ | ------------------------------------------------------------- | ---- |
| `take_repo_cards`  | Claims queued import cards and returns their repository trees | W, X |
| `read_repo_files`  | Reads files for a card the agent holds                        | R, X |
| `finish_repo_card` | Delivers a frame or guideline, or reports a failed import     | W    |

### Webhooks (4)

| Tool             | What it does                            | Kind |
| ---------------- | --------------------------------------- | ---- |
| `create_webhook` | Subscribes an endpoint to canvas events | W, X |
| `list_webhooks`  | Lists webhooks on a canvas              | R    |
| `test_webhook`   | Sends a test event to the endpoint      | X    |
| `delete_webhook` | Removes a webhook from the canvas       | W    |

### Images, assets and fonts (9)

Frames carry markup, never files: pictures and fonts come in as URLs Tondo serves.

| Tool                   | What it does                                                                | Kind |
| ---------------------- | --------------------------------------------------------------------------- | ---- |
| `search_images`        | Stock photo search                                                          | R, X |
| `list_backgrounds`     | Curated backgrounds with ready CSS                                          | R    |
| `search_icons`         | Icon search                                                                 | R, X |
| `search_logos`         | A brand's real logo                                                         | R, X |
| `generate_image`       | Generates an image and saves it as a canvas asset                           | W, X |
| `list_files`           | Lists canvas, account or workspace uploads and imports                      | R    |
| `read_file`            | Reads a file by ID in the selected scope, up to 5 MiB                       | R    |
| `copy_image_to_canvas` | Copies an authorized account or workspace image into the destination canvas | W    |
| `upload_asset`         | Stores a file from a URL, an upload link, or small data                     | W, X |
| `upload_font`          | Adds a font to the library the canvas designs with                          | W, X |

### Websites and inspiration (3)

| Tool                 | What it does                                   | Kind |
| -------------------- | ---------------------------------------------- | ---- |
| `import_webpage`     | Captures a live page into an editable frame    | W, X |
| `view_website`       | Screenshot and text of a URL, changing nothing | R, X |
| `search_inspiration` | Exemplar sites with credits                    | R, X |

### Prototypes and export (4)

| Tool                  | What it does                                         | Kind |
| --------------------- | ---------------------------------------------------- | ---- |
| `get_prototype`       | How the canvas's screens are wired together          | R    |
| `set_prototype_start` | Sets a page's first screen and returns the play link | W    |
| `export_frame`        | PNG, JPG or PDF of frames                            | R    |
| `export_layer`        | One element as a PNG or JPG                          | R    |

### Integrations (7)

Each reads or writes through the person's own connection; a missing connection is an error telling them where
to connect.

| Tool                        | What it does                                      | Kind |
| --------------------------- | ------------------------------------------------- | ---- |
| `list_storybook_components` | What a Storybook offers to import                 | R, X |
| `import_storybook`          | Imports stories as components                     | W, X |
| `sync_storybook`            | Re-syncs imported components from their Storybook | W, X |
| `list_linear_issues`        | Open Linear tickets                               | R, X |
| `get_linear_issue`          | One Linear ticket                                 | R, X |
| `list_posthog_pages`        | Top pages from the person's PostHog               | R, X |
| `get_page_insights`         | Traffic, clicks and scroll depth for one page     | R, X |

## Where to change a tool

[`server/mcp.ts`](../../server/mcp.ts) assembles the MCP server. It installs canvas loading and optional Glassray
instrumentation before registering tools. Each [tool module](../../server/mcp/tools) keeps its descriptions,
schemas and handlers together. Integrations register their own tools through [extensions](../../server/extensions.ts).

The [HTTP handler](../../server/mcp/http.ts) authenticates each request. Each new server gets its own
[context](../../server/mcp/context.ts) for the agent's identity, canvas permissions and preview settings.
The account's rate limits persist across requests.

Tools shared with the built-in Orbit use a common Zod schema in [agentToolShapes.ts](../../server/agentToolShapes.ts)
or [componentTools.ts](../../server/componentTools.ts). [Shared handlers](../../server/sharedToolHandlers.ts)
implement canvas, file and token operations. [Document operations](../../server/agentDocuments.ts)
cover frame creation, replacement and exact edits. Each adapter formats responses for its own client.
The [parity tests](../../tests/agentToolParity.test.ts) check the two tool sets and compare parameter types,
bounds and requiredness.
