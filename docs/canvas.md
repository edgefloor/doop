# Working on a canvas

[← Tondo](../README.md)

## The canvas editor

The bottom toolbar holds the tools; every one has a single-key shortcut. Shapes drawn on the
canvas become standalone elements, and shapes drawn inside a frame become positioned HTML/SVG
layers of that frame, so agents read and edit them like any other markup.

| Tool        | Key | What it does                                                                          |
| ----------- | --- | ------------------------------------------------------------------------------------- |
| Select      | V   | Click to select, drag the background for a marquee, ⇧/⌘-click to add to the selection |
| Hand        | H   | Pan (Space or the middle button pans from any tool)                                   |
| Frame       | F   | Draw an empty frame                                                                   |
| Rectangle   | R   | Draw a rectangle                                                                      |
| Circle      | O   | Draw a circle or ellipse                                                              |
| Vector path | P   | Bézier pen: snaps to its own anchors, previews closing the path; Alt skips snapping   |
| Text        | T   | Place a text layer                                                                    |
| Comment     | C   | Pin a comment to an element or to the canvas                                          |

- **Frames** — drag to move, pull the corner handle to resize, snap to neighbours and guides.
  The Inspector edits name,
  position, size and the raw HTML, marks the frame ready for dev, exports it, and pins it as a
  style reference; **Version history…** in the frame menu previews and restores earlier designs.
- **Elements inside a frame** — click to select, drag a corner grip or edge to resize (⇧ keeps the
  ratio; a `W × H` badge shows the size), drag the element to
  move it within or across frames. The **Design** tab edits fill, stroke, text (font, size, weight,
  alignment), opacity, corner radius, rotation, position, flex layout (direction, gap, padding,
  wrap, alignment) and image fills; **HTML** shows its source; **Prototype** wires interactions. The
  floating toolbar adds Comment, **Ask AI** (pre-fills an `@mention`), Code, Edit text and Copy link.
- **Rich text** — double-click text to edit it. Select words and use the formatting toolbar for
  bold, italic, underline, strikethrough, bulleted lists or numbered lists. ⌘/Ctrl+B, I and U toggle
  inline formatting; ⌘/Ctrl+⇧+7 or 8 toggles numbered or bulleted lists. Enter continues a list;
  Enter on an empty item leaves it. With a text layer selected on the canvas, ⌘/Ctrl+B, I, U and
  ⌘/Ctrl+⇧+X toggle the whole layer and ⌘/Ctrl+⇧+7 or 8 make it a list, as in Figma. Esc finishes editing; formatting saves with the frame and
  supports undo/redo. With words selected, the Design panel's font, size, weight and color edit
  that run alone; selecting the whole layer shows **Mixed** where its runs differ, and a value set
  there applies to all of them, as in Figma.
- **Path editing** — double-click a path to drag its anchors and Bézier handles, switch points
  between corner and curve, or delete them. Alt moves one handle on its own; ⇧ constrains its angle.
- **Layers** — a searchable tree of pages, frames and elements: drag to reorder or reparent, hide,
  lock, collapse, and right-click an element for copy, paste, duplicate, Copy HTML, Copy selector
  and Copy link to element.
- **Rulers and guides** — ⇧R shows rulers; drag out of one to add a guide. Guides belong to the page,
  undo like any edit, and everything snaps to them within 8 screen pixels.
- **Zoom** — 8% to 1600%. Wheel pans, ⌘/Ctrl + wheel or a pinch zooms; a 1px pixel grid fades in from
  300%. The zoom menu has 50/100/200% presets and the rulers toggle.
- **Panels** — the right side panel has **Agents**, **Comments**, **Activity** and **Memory** tabs;
  Layers and the side panel can be resized. Drag the divider between Pages and Layers to change
  their split; arrow keys move it, Home and End reach its limits, and Tondo remembers it per canvas.
  Pages starts compact until you resize it. ⌘. hides all UI.
- **Themes** — Light, Dark or System under Settings → Appearance.
- **Phones** — the canvas works on a phone: one-finger pan, pinch zoom, tap to comment, and bottom
  sheets for canvas actions, Layers and the Inspector.

| Shortcut         | Action                                                 |
| ---------------- | ------------------------------------------------------ |
| ⌘Z / ⌘⇧Z (or ⌘Y) | Undo / redo your own edits                             |
| ⌘C / ⌘V / ⌘D     | Copy, paste, duplicate frames or layers                |
| ⌫                | Delete the selected element, else the selected frames  |
| ⌘⇧H / ⌘⇧L        | Hide / lock the selection                              |
| ⌥↑ / ⌥↓          | Move a layer up or down (Layers panel)                 |
| ⇧1 / ⇧2          | Zoom to fit everything / the selection                 |
| ⌘0 / ⌘+ / ⌘−     | Zoom to 100%, in, out                                  |
| ⇧R               | Toggle rulers                                          |
| ⌘.               | Hide or show all UI                                    |
| ⌘⌥↩              | Present from the selected frame (Ctrl+Alt+↩ elsewhere) |
| ⌘K               | Open the Agents composer (on Home: the search palette) |
| Esc              | Deselect, stop following                               |

Click a collaborator's avatar to follow their viewport; an agent's avatar flies you to what it is
working on. Placeholder
frames show where an agent that has picked up a card is about to design.

## Comments, imports and exports

Comment on any element or anywhere on the canvas. The **Comments** tab lists the page's threads
(open or resolved) with their replies. `@mention` an agent role in a comment or a reply (for example
`@orbit`) to queue a design card; the agent's answer comes back in the thread. People who miss a
comment get an email digest (opt out under Settings → Account), and canvases opened through a
view-only or comment-only link show a badge and disable editing.

The import source picker offers **Website** (one page, or discover a whole site and pick its pages),
**Live app** (the [sync snippet](#design-sync)), and
**GitHub repo** (through the GitHub App or a fine-grained token: Tondo reviews the repo's screens and
components and queues cards for Orbit to sketch them and extract the design system into a
style guide).

Right-click a frame and choose **Export…** to download PNG, JPG or a vector PDF (of the frame, or of
every selected frame as one PDF). **Export** in the top bar binds any frames of the page into one PDF. A progress toast tracks the render. On a self-hosted instance, anyone with a frame image URL can view the image.
The [membership edition](../TONDO.md) protects media separately.

## Integrations

**Integrations** in the rail is where an account connects the outside tools Tondo works with:

| Integration | What it does                                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Linear      | Read issues through MCP, or delegate an issue to Tondo: it designs a canvas and reports the result back to Linear ([setup](linear.md)) |
| Slack       | Mention `@Tondo` with a brief; it designs a canvas and posts the result in the thread ([setup](slack.md))                              |
| Meta Ads    | Pull ad creatives onto a canvas on a schedule with an [automation](canvas.md#automations)                                              |

**Outbound webhooks** (Settings → Webhooks) POST a signed JSON event to your own URL when a
comment is created, replied to or resolved, when a frame is created, or when an agent finishes or
fails a board card, with retries and a test ping ([events and signatures](webhooks.md)).

To reference a specific element in feedback, select it and choose **Copy link**
in its floating toolbar, or right-click its Layers row and choose **Copy link to
element**. Opening the link selects the element and opens its properties on the
correct page. The URL includes the canvas ID, frame ID and URL-encoded CSS
`selector`, so an AI agent can locate it in the frame HTML. Canvas access rules
still apply. Selectors that use element IDs survive layout changes; selectors
based on sibling positions can change when the HTML is restructured.

## Approve screens for development

Select a frame and turn on **Development → Mark as approved** in the inspector,
or right-click one or more frames and choose **Mark ready for dev**. A green badge
appears above the screen and in Layers. Hover the toggle row or a badge to see
who approved it and when. Turn the toggle off to move an approved screen back to draft.

Changing the HTML or frame dimensions switches an approved screen to **Needs review**;
review it and turn **Mark as approved** on again. Moving, renaming, hiding, locking, or moving
between pages keeps approval. Copies start as drafts. An approval checks the frame
revision so a concurrent edit cannot accidentally be approved, and waits for live
design streams to finish.

Agents can read `approvalStatus` (`draft`, `ready_for_dev`, `needs_review`) and
`approval` attribution in `get_canvas` and `get_frame`. Call
`get_canvas({ canvas_id, approval_status: "ready_for_dev" })` to find approved
screens, then re-read `get_frame` before implementing. Only `ready_for_dev` is
current sign-off. Approval is set by people in the app, or by an agent when a person asks
it to: `set_frame_approval({ frame_id, status: "ready_for_dev" | "draft" })` (MCP and Orbit) records the approval in that person's name, with the agent shown as "via". An agent
never approves unasked, and automation runs cannot approve. In **Automations**, choose
**Designs are approved** to run a workflow when frames on a selected canvas become
ready for dev. Without an enabled workflow, approval only records sign-off.

The REST equivalent is `PUT /api/frames/:id/approval` with
`{ status: "ready_for_dev" | "draft", expectedUpdatedAt }`. The signed-in user's
identity supplies the attribution; the endpoint uses the same canvas access rules
as editing and returns `409` when the reviewed revision is stale.

## Clickable prototypes

Turn frames into a flow you can click through. Switch on **Prototype mode** (top bar), pick an
element and add an interaction in its **Prototype** tab, or drag the handle on its right edge
onto another frame. Each interaction is a trigger (click, hover, press, a key or a delay) and an
action (go to a frame, open one as an overlay, go back, close the overlay, scroll, open a link),
with an optional transition: dissolve, slide or push. Connectors on the canvas show where every
element leads, and a **Start** flag marks the frame each page's flow begins on.

Press **Play** to run it full screen, or share `/c/<canvas-id>/proto`: the player follows the
same canvas access rules, and the browser's Back and Forward walk the flow. Frames stay live
while you play, so an edit on the canvas shows up on the screen you are looking at.

Interactions are plain attributes on the element in the frame HTML, so they sync, version and
export with the frame, and agents write them with the same tools they design with:

```html
<button data-tondo-on="click" data-tondo-action="navigate:<frameId>" data-tondo-transition="push-left">
  Book stay
</button>
```

Agents check their wiring with `get_prototype`, which flags links to missing frames, and set
the start with `set_prototype_start`. Both the MCP server and Orbit have them.
The full attribute reference is in [`.context/specs/prototyping.md`](../.context/specs/prototyping.md).

## Design sync

Server-side import can't reach apps behind SSO or a VPN. The **Tondo sync snippet** flips the capture
to the user's browser: mint a write-only key under a canvas's **Import → Live app**, drop one tag into the app —

```html
<script async src="https://tondo.example.com/tondo-sync.js?key=dk_…"></script>
```

— and every distinct screen people visit lands on that canvas as a frame (one row per app), imported
once: a grace window (`SYNC_FREEZE_MS`, 15 minutes by default) lets the first capture settle (scroll reveals, late images), then the frame
freezes so later visits — different viewports, other users' data, open menus — never churn it. Deleting
a frame re-imports it on the next visit; navigation counts keep accumulating regardless. Routes are
normalized (`/orders/8231` → `/orders/:id`) so each screen maps to one
frame; captures are serialized from the CSSOM (so styled-components/emotion output survives), and
same-origin webfonts and small images are inlined as data: URIs — fonts require CORS inside the
sandboxed frame, and intranet URLs would never render for viewers outside the network. Scripts are
stripped client- and server-side, input values are always dropped, and anything marked `data-tondo-mask`
is redacted before upload (`data-tondo-sync-ignore` excludes an element entirely). The key is the whole
credential: it can only write frames to its one canvas, so revoking it under Import → Live app cuts the
app off instantly. Endpoint: `POST /ingest/<key>` (CORS-open, no cookies).

## Automations

An automation runs on a schedule (daily, weekdays or weekly, in any time zone) or
when designs on a selected canvas are approved. Configure up to six steps at `/automations`.
Approval presets make different sizes, localize designs, or create companion assets;
edit the brief to choose dimensions, languages and deliverables. Generated designs start as drafts.

- **Pull steps** land designs on a canvas: **Meta ad creatives** (up to 200 ads, each with its image,
  name, copy and CTA; `META_APP_ID`/`_SECRET`, read-only `ads_read` scope).
- **Agent steps** queue a board card for one Orbit role, identical to a card a person writes,
  and billed to the automation's owner. Following steps wait until that card completes.
- **Create Linear ticket** uses the owner's connected Linear account and selected team.
  The connection needs permission to create issues.
- **Post to Slack** uses the owner's Slack installation and a channel ID. Invite @Tondo
  to the destination channel. Both handoff actions include source design links and links
  produced by earlier steps.

Schedules are checked every minute; approvals and ongoing work every five seconds. One run
per automation is active at a time. Up to ten approvals are grouped into each run, with each
approval processed once, including after a restart or run-history cleanup. Enabling a workflow
watches future approvals; **Run now** (⌘⌥↩, Ctrl+Alt+↩ elsewhere) also picks up existing, unprocessed approvals.
Changing an approved source to draft or needs review stops its remaining workflow steps.
Agent work times out after one hour. Sizes, languages, and asset briefs are editable presets.

Every run has a summary or an actionable error. Interrupted external calls fail visibly instead
of automatically repeating a possibly successful ticket or message. Check the destination before
reapproving a design to start another run. Approval receipts are retained until the automation is
deleted; completed run history is limited to 100 entries. Existing scheduled automations retain
their schedules and now wait for agent completion between steps.

Types live in [`shared/automations.ts`](../shared/automations.ts), the runner in
[`server/automations.ts`](../server/automations.ts).
