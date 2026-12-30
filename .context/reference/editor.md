# Canvas editor: links, camera, selection and commands

Behaviour notes, read on demand (not auto-imported). Each entry says how the feature works now: when a change
alters it, edit the entry in place rather than appending, and leave dates and PR numbers to git. Index of every
page: [INDEX.md](INDEX.md).

## Links and element ids

- Element ids (`shared/elementId.ts`): anything outside a frame that points at an element
  inside it uses the element's `data-tondo-id` attribute, stamped into the frame HTML the first
  time something needs it (a comment, an element link, a layer rename, whose undo and redo find the element by it) and kept by agents like every other
  `data-tondo-*` attribute. The server stamps (`shared/elementIds.ts`, parse5 by source offset, shared with the canvas actor's dry run,
  so nothing else is re-serialized; `actions.ensureElementId`, exposed as
  `POST /api/frames/:id/element-id` to the comment role) as an annotation: `store.updateFrame`'s
  `annotation` option keeps `ready_for_dev` sign-off, and no version or activity line is written.
  Nor is it an edit: `updatedBy` stays the design's last author and `updatedAt` moves one step past
  the version before (`annotationVersion` in `shared/frameFields.ts`), not to now, so a save made
  against the older version is still a conflict, while agents reading `updatedBy`/`updatedAt` for
  who is mid-edit are not told a commenter just edited the frame. Every annotation writer (stamps,
  token and theme renames, component markup written out again) on both hosts files it so.
  A positional path that does not resolve in the saved HTML (a script-made element, a frame
  mid-stream) is refused, and a comment falls back to the frame at its point. The frame runtime's
  probe reports an existing id as `elementId`; its positional `cssPath` is now only the editor's
  internal selection language.
- Element links use `/c/<canvasId>?frame=<frameId>&element=<data-tondo-id>` (no selector form,
  and no backwards compatibility for the old one). `src/lib/elementLink.ts` owns copying from the
  element menu and Layers menu, stamping first when the element has no id; `Stage.tsx`
  focuses its page and frame; `frame/useFrameSelection.ts` resolves the id in the ready iframe, including
  script-created elements, re-picks the positional path so the Layers panel follows, and falls
  back to frame details if nothing carries the id. Browser regressions in
  `tests/pageCanvas.browser.test.ts` cover initial loading, cross-page links, stamping on copy,
  clipboard round trips, history and script-created or script-removed elements.
  Links inside a frame are followed with ⌘-click (Ctrl elsewhere) in Select (`resolveFrameLink`),
  every link the way a browser would take it: a link to a frame of the open canvas moves the camera
  there (`Stage.followFrameLink`), a page link switches to that page, `#id` scrolls the frame's own
  document (`tondo:anchor`; a bare `#` to the top), and anything else opens in a new tab (a relative
  path against Tondo's origin; the system browser in the desktop shell), `mailto:` and `tel:` in
  their app. Never followed: a scheme outside http(s), mailto and tel (`javascript:`, `data:`), and
  a link into this canvas naming a frame or page that is gone or hidden. Only while the chord is
  held does a followable link wear a hand cursor and a brand outline (`useLinkModifier`, the
  runtime's `linkRect`); a plain click still selects. The browser can show a frame document's own
  cursor through the shield (a link's hand), so the frame wears the surface's cursor (`tondo:cursor`,
  the runtime's `vCursorSheet`) except while text is edited; the prototype player sends none, so a
  played design keeps its cursors. In a text edit, a click on nothing editable ends the edit as
  Escape does (not the click ending a text drag that let go past the text). Leaving an untouched
  text session sends no save, so a change that arrived during selection survives. Tests:
  `frameLinkTarget.test.ts`, the link case in `tests/pageCanvas.browser.test.ts`, the cursor case in
  `richText.browser.test.ts`. Opening a text edit hands the page's keyboard to the frame
  (`enterEdit` in `frame/useFrameEditing.ts` focuses the iframe): the double-click lands on the shield, and
  the sandboxed document's own `focus()` on the text often cannot take the keyboard without a click
  of its own, so typed letters ran the canvas's tool keys (T, R…). In editable button labels,
  Space inserts text and keeps the caret in place without activating the button. Tests include
  `textEditTyping.browser.test.ts`, the double-click case in `drawingShapes.browser.test.ts`.
- Page links are `/c/<canvasId>?page=<pageId>` (`src/lib/pageLink.ts`, pure). `openingPageId` opens
  the linked frame's page, then the named page, then the default (the first page, or a library's
  components page). Missing targets fall through. When a link names no page, frame, element or
  comment, `editorOpeningSearch` supplies the last page viewed on this canvas to both the room
  join and the store's `setCanvas`, so the first paint is already on that page. A rejoin
  keeps the page the person is on. `followPageInUrl` (`src/lib/pageUrl.ts`, mounted by
  `CanvasPage`) then keeps the address bar on the open page with `history.replaceState`,
  so Back leaves the canvas rather than walking page
  switches: `pageSearch` drops `page` on the default page, leaves a frame link on the open page
  alone, drops a frame, element or comment link to another page, and keeps every other parameter.
  On a phone a frame link centers and selects the design without covering it with a sheet.
  Tap the frame name to inspect its properties. See `canvasLayout.browser.test.ts`.
  A history entry that names a page opens it. The URL is this browser's view: a remote page-list
  change moves nobody, except off a deleted page. "Copy link to page" is in the page row's menu
  (`PagesPanel.tsx`, viewers too; the link always names its page). Agents get the form in the MCP
  instructions, the guide's Pages bullet and the resident kickoff. Tests: `pageLink.fast.test.ts`, the
  "pages in the URL" cases in `tests/pageCanvas.browser.test.ts`.
- The Pages heading opens a page picker when the canvas has more than one page. It shows
  the current position in page order, and the list follows the active page on navigation.
  The same picker switches pages inside Find without losing the layer query and moves
  selected frames from the rail. Search by page name or combine words from the page and
  one of its frames. Page numbers stay in canvas order and the preview favours matching
  or distinctive frame names, using only metadata (`pageDestinations.ts`). A move skips
  locked frames and selects the moved frames on arrival unless the person has already
  navigated or changed selection. In Layers, repeated sibling groups show their own
  heading when available, without changing their saved names. Tests include
  `pageDestinations.browser.test.ts`, `pageControls.browser.test.ts` and `pageEdits.test.ts`.
- Find (⌘F, ⌥⌘F with the replace fields, or the magnifier in the Pages heading; viewers too, without replace) is the
  canvas's one search. `FindPanel.tsx` takes the place of the page list and the layer tree in the Layers tab, as
  Figma's Find does. `findInCanvas` (`src/lib/find.ts`, pure) reads the open page's frame names, layer names (what the
  tree's row shows, or `div.hero` for an unnamed layer; an unnamed text layer goes by its tag, its words are the text
  search's) and text (`findText.ts`), in document order under each frame. Other pages are searched by page and frame
  name only, since a page not opened yet has no HTML here, and are listed apart. The page picker switches
  the active page and keeps the query and filters. Repeated matches within a frame show a distinguishing
  ancestor or heading when available. ↩ / ⇧↩, ↓ / ↑ and the Edit menu's
  Find next / previous step through the open page's results, each picked and centred at reading size; ↩ goes to another page only when
  this one has none. From another tab they bring the Layers tab back first. A long list draws more as it is scrolled. One options button, as in Figma, holds Find / Replace, the kind to narrow to (`typeOf`,
  `narrow`) with a count of each, Match case and Whole words. Replace is for text: it lists nothing else, and picking
  another kind goes back to Find. It passes over locked layers and linked instances (a lock marks their rows), skips
  identical matches, goes on to the first match after the new text, and Replace all is one undo step across frames. The state is the store's (`find`, `findQuery`): ⌘F opens a collapsed panel (a phone's
  sheet) for as long as Find is open, without changing the saved choice; Esc or ✕ goes back to the lists.
  On phones, tapping a Find result reveals the canvas. Reopening Layers shows the selected branch.
  ⇧0 or Return to view before search in the zoom menu restores the page, pan and zoom from before the first
  jump, even after Find closes. Removing that page clears the shortcut. Tests include `find.test.ts`,
  `findPanel.test.tsx`, `findText.test.ts` and `findNavigation.browser.test.ts`.

## Camera and view

- Web and desktop keep the last page and up to 64 page cameras per canvas and account in local
  storage (`src/lib/canvasViews.ts`). Guests keep them in memory for the visit. Stage saves after
  a move settles, before switching pages or following someone, and when hidden or closed. Reopening
  keeps the same world point centred at the saved zoom, even in a resized window. A single
  compact frame left fitted to the page refits around the current panels on return. Frame and comment
  links focus their targets first. A page without a saved camera gets its usual initial fit.
  A live window width change keeps that centre at a manually chosen zoom too. An automatic whole-page
  fit tracks available width. Height-only keyboard changes leave the camera alone.
  Tests include `canvasLayout.browser.test.ts`, `canvasViews.test.ts`, `pageWaits.test.ts` and `pageControls.browser.test.ts`.
- Compare frames (⇧3) opens two to four visible frames on the same page in selection order.
  Use Compare beside the desktop zoom controls, the frame menu, View or the command palette.
  A phone carries the action inside the zoom menu. Letters and ← / → isolate one design,
  0 brings back the group. Click a detail or use + / − to switch between Fit, 100% and 200%.
  Drag, scroll or use Shift with the arrows to pan the same area across different sizes.
  Escape keeps the original selection and view. Show on canvas selects and fits the original.
  While one member remains selected, Compare again reopens the set with its latest artwork.
  Only the IDs stay in memory for the canvas visit. No documents are saved or rearranged.
  `FrameComparison.tsx` uses separate sandboxed renderers and keeps a missing frame's letter
  in place. See `frameComparison.browser.test.ts`.
- Modal dialogs, confirmations and selects own their keys and clipboard (`isModalTarget`).
  Version history loads only the selected revision. Arrows step through revisions while keeping the
  inspection point. Compare pairs it with Current at Fit, 100% or 200%. Changes overlays both
  sandboxed documents and lights up visual differences. Pick a detail at Fit to inspect it in both panes.
  Drag or scroll to pan them together. Both panes follow the same point in artwork pixels, each
  stopping at its own edges. The frame menu and Inspector share one dialog across resizes.
  Restore asks for confirmation with author, time and size. A concurrent edit reopens comparison with
  the latest design before another attempt. The server checks the revision again at write time.
  The replaced design and size form one guarded undo step. See `frameHistory.browser.test.ts`,
  `frameHistoryReview.browser.test.ts` and `frameHistoryRecovery.browser.test.ts`.
- On self-hosted signup, `server/demo.ts` streams an editable invitation into the first canvas.
  Getting started opens folded. `Onboarding.tsx` fits the new demo once if the page was empty,
  the demo is still its only frame, the camera is untouched and nobody is being followed.
  This first view and freshly created Home designs open with Agents folded. At widths where
  Agents and Properties share a column, Layers folds for this visit too. `firstDesign.ts`
  tracks the canvas and frame only in that tab. `FirstEdit.tsx` uses the real heading's bounds to
  start normal text editing, and the invitation links to Home's gallery. Selection, a tool or
  page change or leaving the canvas ends the offer. See `onboarding.browser.test.ts` and
  `homeJourney.browser.test.ts`.
- With Select on a touchscreen, swipe over unselected artwork or a frame name to pan. Tap to select,
  then drag the selection to edit. Swiping elsewhere keeps the pick. Viewers can pan over a selected
  frame too. Pinch around the moving midpoint, then continue panning with either remaining finger.
  A new tap can select again. A touch can drift 6 screen px. A second phone tap on a label
  keeps the nested pick. Use Text for inline typing. Mouse double-click still edits text.
  See `stageTouch.browser.test.ts` and `touchSelection.browser.test.ts`.
- During a pan, box selection or box zoom, dragging across a panel leaves its text unselected.
  `useStageGestures.ts` cancels `selectstart` until the drag ends, so the browser can still move
  focus out of an edit and a long press can open the canvas menu. The panels keep their selection
  styles throughout the drag. Tests include `stagePan.test.tsx` and `canvasRenders.browser.test.ts`.
- The camera runs from 8% to 1600% (`MAX_ZOOM`, mirrored by `FOLLOW_MAX_ZOOM`).
  Chromium keeps the world at 1× layout zoom. After 50 ms of camera rest at 400% and above,
  or 250 ms below that, `visibleFrameZoom.ts` gives each visible iframe CSS zoom k and an
  inverse scale. Loading more frames and scrolling against a zoom limit leave that deadline
  alone. Frames arriving during a density change get a follow-up pass. Chromium takes k as pixel density
  even out of process. The document keeps its design viewport. The drag preview uses the same
  density. k rounds up to a whole number from 1 to 16 so the iframe box stays on whole pixels.
  Newly mounted frames and standalone shapes start at the current density only on screen.
  If the camera zooms out during startup they drop the excess before showing the first document.
  This avoids a stage capture during the next press (`drawingShapes.browser.test.ts`,
  `drawingGeometry.browser.test.ts`, `parkedFrames.browser.test.ts`).
  During a deep zoom out, once k reaches four times the required density, the iframe returns
  to 1× immediately so Chrome can draw the newly exposed areas before the camera settles.
  Parked documents return to 1× as well.
  From 400%, the editor also prepares one preview of the design covering the most screen area.
  It rechecks which design to use after 50 ms of rest. `frameRaster.ts` draws the live document into a canvas up to 768 px
  on its longer side. Only public local assets can be fetched for it, without credentials.
  When the camera returns to 100% or below, the preview sits behind the iframe for up to two
  seconds. It fills any missing tiles while Chrome paints, without covering live content or
  intercepting input. A document or size change, parking, or unmount discards it. Standalone
  shapes skip previews. Zooming never waits for a preview that is unavailable or still drawing.
  On browsers with scoped view transitions, each affected frame answers `tondo:zoom-ready` after
  two recent animation callbacks. This avoids starting a capture while Chrome is still drawing
  a large overview. A 64 ms snapshot of the clipped stage covers the density change in either
  direction. Moving the camera cancels the wait or snapshot. Without scoped transitions or after
  a 150 ms readiness timeout the editor changes density directly. Tests in `frameEdge.browser.test.ts`,
  `parkedFrames.browser.test.ts` and `drawingGeometry.browser.test.ts` cover these paths.
  Other engines lay the world out at CSS zoom k and transform it by `scale(zoom / k)`.
  Each iframe undoes k with `zoom: 1/k` and `scale(k)`. `src/lib/layoutZoom.ts` snaps k to a
  float32 whose inverse multiplies back to exactly 1, since engines multiply zoom in float32.
  WebKit (Safari, the Linux desktop app) rasterizes a composited layer at its CSS size, so a transform-only
  scale went soft past 100%. Both engines tile what is on screen, so backing memory follows the
  viewport, not k. From 300% a 1px pixel grid fades in over the frames (full at 500%): the
  Stage draws it over the bare paper, under the world, and each frame draws its own over its
  document and under its chrome (`PixelGrid.tsx`, faded by `--pixel-grid`), so pins, threads,
  grips, cursors and guides stay above it. Tests: `pixelGrid.browser.test.ts`. Other people's
  cursors and name tags keep their screen size throughout a zoom. `Cursors.tsx` smooths only
  their movement (`translate`) and applies the inverse scale immediately. Frame
  names sit inside their frame, counter-scaled by `--zoom`, so they keep size and gap at every
  zoom and stack with their own frame (a later frame covers an earlier frame's name, never the
  reverse). The selected frame's size badge lives in a screen-space layer (`FrameLabelLayer`),
  placed from `--vx`/`--vy`/`--zoom`. The camera's offset (`--vx`/`--vy`) is written on that layer alone and
  `--zoom` on the stage only when the zoom changes: a custom property inherits into every frame's chrome, so a
  pan writes none over the frames (`frameSizeBadge.browser.test.ts`). ⇧1 / ⇧2 (fit all / fit selection), frame deep links and
  fly-tos fit into the stage area the top bar and floating panels leave open: `CanvasPage` passes
  `Stage` the `insets` its chrome covers and `fitBox` (`src/lib/viewFit.ts`) centres there.
  With nested layers selected, ⇧2 fits their live bounds, including rotation of the containing frame
  (`selectionBounds.ts`). Enter in Layers focuses the row and hands the keyboard back to the canvas.
  A newer selection or a manual pan takes precedence over a pending jump.
  Pan and zoom keep the hover highlight while the pointer still hits the same element.
  `useCameraHover` tracks the pointer once per stage. While the camera moves, it checks the
  previous surface at most once per 40 ms and clears a stale highlight. After 120 ms at rest,
  the surface now under the pointer picks the next element. A zoom around the pointer usually
  leaves the design point unchanged and skips the intermediate iframe probes.
  `FrameOverlays` isolates the highlight and its solid tint. The changing zoom percentage
  has its own layer too. This limits repaints of Chromium tiles shared with the tools and Agents
  panel, which could leave gaps under graphics memory pressure. Tests: `frameHover.browser.test.ts`,
  `canvasRenders.browser.test.ts`, `viewFit.fast.test.ts`,
  `fitSelection.browser.test.ts`.
- Animations while zooming (`src/hooks/use-hold-animations.ts`, called by `Stage`; the frame runtime's `hold.ts`):
  while the camera's zoom changes, every frame's animations hold still, and they go on from where they stopped 500 ms
  after the last zoom step, past the settle's relayout. A running animation draws its frame again on every zoom step,
  at the canvas's pixel density: on a sample canvas zoomed to fit, ten landing pages with endless animations made a
  zoom run at 18 fps, the camera moving half a second after the last input; held, 36 fps. Held: every animation the
  browser runs for the document (CSS animations and transitions, a script's Web Animations) at `playbackRate` 0, and
  each outermost `<svg>`'s own clock (`<animate>`) paused; afterwards the speed each had comes back, unless the
  design set another meanwhile. Not `pause()`: once a script pauses or plays a CSS animation, the browser stops
  following the design's `animation-play-state` for it, so a hover that pauses a ticker would stop working. Not a
  stylesheet of `animation-play-state: paused`: adding and removing it restyles every element of every frame, and it
  reaches neither Web Animations nor SVG. The design's scripts (`requestAnimationFrame` loops, timers) run on: most
  draw from the clock, so a loop held back would jump ahead by the time it missed. An animation that starts while held
  runs; a frame mounted mid-zoom is held from the next zoom step (`setFramesHeld` in `frameBridge.ts` tells each
  frame once). Only a frame that animates is told: a message wakes a frame, and on 400 still frames the messages alone
  made a zoom lag (the camera still 0.6 s after the last input, 0.9 s with them). The runtime says once that its
  document animates (`tondo:animates`), on the browser's own event when a CSS animation or an SVG `<animate>` starts
  (`animationstart`, `beginEvent`), so nothing is checked per render. A frame whose only animations are a script's
  Web Animations is not held. Pans and drags hold nothing (measured: little or no
  gain, and panning is how people look around), nor
  does prototype mode, whose designs are being played. Nothing is saved: an export or snapshot taken meanwhile is
  unchanged. Test: `holdAnimations.browser.test.ts`.
- Desktop browsers with `moveBefore` keep offscreen documents (`src/hooks/use-parked-frames.ts`). Once a
  frame leaves the stage, including its turned bounds and any stroke bleed, `Element.moveBefore` moves
  its iframe into a stationary, inert, transparent container clipped to one pixel inside the viewport.
  Keeping that intersection lets Chromium retain the frame's paint. Moving it outside the viewport,
  even briefly on the way back, could leave a white rectangle until the browser painted it again.
  The iframe returns to its place in the world as soon as the frame reaches the stage. The title,
  pins and grips stay in the world until the frame is a full stage away, then the box takes
  `display: none` to avoid unnecessary style and hit testing work.
  Stationary documents avoid the per-iframe position updates that slow the camera on large pages.
  They keep their design dimensions, scripts and measurements. They can also keep running animations
  and using browser memory. The camera, stage resize and `FrameStack`'s `onDrawn` update the positions.
  Before unmount, `unpark` returns the iframe to its box so React removes them together. An open
  comment thread follows the camera while its pin has no box and measures the pin again when it returns.
  Session replay stops recording a parked document (`data-tondo-park`, `src/lib/frameReplay.ts`) and
  records it afresh when it returns.
  Tests include `parkedFrames.fast.test.ts`, `parkedFrames.browser.test.ts` and `frameReplay.browser.test.ts`.
- On phone layouts and touch devices, `src/hooks/use-frame-window.ts` keeps the primary selection and
  open comment thread live across pans. Automatic mounts prefer streams and then nearby frames, within
  limits on document count, large surfaces, estimated backing pixels and image references. At overview
  scale, small artboards on crowded pages use previews. Every other visible frame outside the live
  budget also gets a preview. Tapping one opens the live document.
  `src/components/StagePreview.tsx` loads and decodes up to three previews at once. It keeps the last
  image during streaming and swaps it once the settled revision decodes. `shared/stagePreview.ts`
  budgets by projected area and aspect ratio across preview frames only. Both the planner and server
  support up to 3× density and a 4096 px long edge within a four-megapixel target. On promotion the
  same decoded image covers the live surface until HTML, queued images and fonts settle for two
  animation ticks. The cover accepts no input and has a timeout for stalled assets or a failed boot.
  The stage reuses decoded images across pans and zooms within 256 entries, 2 MiB of JPEGs and
  four megapixels. Frame versions and preview sizes have separate keys. A page, canvas, token,
  theme or component change starts a fresh cache. Unmounting detaches images from old stage nodes.
  `src/lib/frameBridge.ts` releases request timers on reply and settles outstanding requests on unmount.
  Browsers without `moveBefore` also unmount distant frames on desktop, with half a stage of overscan.
  Remounting starts the design's scripts again with the latest HTML.
  If a mobile tab restores the active canvas marker in session storage after an interrupted visit,
  automatic mounts stay off for that visit. Picking a frame opens it. A clean pagehide clears the marker.
  The room remains connected. On mobile, `src/lib/ws.ts` coalesces remote stream snapshots per frame
  for up to 150 ms and flushes before the next different room operation. See `pageLoading.browser.test.ts`.
- Following (`src/lib/follow.ts`, the loop in `Stage.tsx`, `FollowFrame.tsx`): every face in the
  presence stack is a toggle. A person is followed by their camera (`cameraToFollow`). An agent is
  followed to the frame it works on (`agentFollowFrame`, by `locatePresence`), fitted into the open
  stage, onto its page first, and again when it changes page, position or width. On reconnect
  the new room snapshot replaces cached cursors. The editor announces its viewport and current
  selection after the room sends init, even if neither changed while disconnected. Agents leave
  the roster whenever they go idle and come back as the same `agent:<name>` clientId, so an agent
  follow outlives that (`followedAgent` keeps it named and the pill says it is idle). Opening a comment
  pin, choosing a camera destination or moving the camera ends a follow immediately, as do Esc, the
  pill's ✕ and leaving the canvas. Opening a thread or starting a follow also cancels the pending
  camera jump to a new frame from the prompt bar. When following ends without a move,
  the last followed view stays on screen. It cannot replace the saved page or camera until the
  viewer moves the camera themselves. Tests include `stageFollow.test.tsx`, `follow.fast.test.ts` and `pageCanvas.browser.test.ts`.
- View options (`src/lib/viewOptions.ts`, per browser under `tondo:view-options`): the zoom pill's
  menu opens on a field for a typed level (`150`, `150%`; `parseZoomPercent`) and switches the
  pixel grid (⇧'), other people's cursors (⌘⌥\ / Ctrl+Alt+\) and the comment pins (⇧C), each read
  by `code` (registry actions `pixel-grid`, `comments`, `cursors`). Hidden pins still show under
  the Comment tool and for a thread that is open. Tests: `viewOptions.test.ts`, `zoomMenu.test.tsx`.
- The canvas's layout follows the window's width and the pointer (`readCanvasLayout` in `src/hooks/use-mobile.ts`;
  `phone:` and `desktop:` in CSS): `wide` past 900px, on a touch screen too; `narrow` from 640 to 900px with a mouse or
  trackpad, the desktop editor in a split pane; `phone` under 640px, or up to 900px on a touch screen, with the tool
  rail along the bottom and panels as sheets. On entering the phone layout, panels wait for an open dialog to close
  before becoming sheets. If both right panels were open, closing Agents reveals the Inspector. A narrow window folds
  Import, Export, Share and Present into the bar's ••• menu and shows one side panel at a time. Opening one closes
  Layers and Agents (`roomForPanel` in the store), and the
  properties of what is picked wait while either is open. It starts with Layers closed; opening or closing Layers there
  is not remembered (`resetLayersOpen`), so a wide window keeps its own choice. Tests: `canvasLayout.browser.test.ts`,
  `canvasLayout.test.tsx`, `canvasToolRail.browser.test.ts`.
- Canvas panel layout (Settings → Appearance → Canvas panels, `src/lib/panelLayout.ts`, per
  browser under `tondo:panel-layout`): `floating` (the default) keeps the islands over a
  full-window stage. On desktop the Layers, Components and Tokens shortcuts sit above the
  drawing tools in one column. Opening a panel moves the shortcuts into its header and the
  tools to its right. The collapse button or Escape in the header restores the two islands
  (`canvasToolRail.browser.test.ts`). Getting started aligns under the tools when it fits.
  On the right, the Inspector shortcut sits in its own island above the Agents tabs.
  Each island hides while its panel is open. `docked` makes Layers, the tool rail, the icon islands, the Inspector /
  element panel and Agents flush columns (`Panel surface="docked"`), the bar a solid strip
  (`TopBar variant="docked"`), and the stage itself the gap between them (`Stage bounds`), so its
  rulers sit on its own edges and fits need no insets. Phones and ⌘. ignore it. `chromeLayout` in
  `CanvasPage.tsx` holds both geometries; docked panels keep the stage at least 320px wide as far as their minimums allow, and ⌘V / image drops centre on the stage (`stageViewportSize`), not the window. Tests: `panelLayout.test.ts`, the docked case in
  `fitSelection.browser.test.ts`.
- The properties slot (the frame Inspector or the element panel) opens on a click on a frame's
  name or a pick of an element. An open Inspector follows frame titles and frame rows in Layers
  without remounting. Box drafts reset for each frame. Surface picks, paste and undo still dismiss
  it on a change of frame. Closing either from the rail or the panel's ✕ keeps the frame and
  element selected and sets `propertiesClosed` (per browser under `tondo:element-panel-closed`), one
  flag for the shared slot: later name clicks and picks leave it shut until the rail's button opens
  it again. A frame or element link still opens the Inspector, as an explicit ask. Phones have no
  rail, so there a tap on the name opens the slot again. Tests: `layersSelection.test.ts`.
- Inspect (I) opens the read-only properties rail for any canvas role. A tap or click
  picks the rendered layer even inside a group or lock. Dragging pans. The parent arrow
  walks the live DOM. The panel shows the current frame status, bounds and edge offsets
  in design pixels, and selected computed CSS. Select a value to copy it or the copy
  icon for a group of declarations. A blocked clipboard offers selectable text.
  On phones, Inspect on the selected layer opens the details above the tools.
  `HandoffPanel.tsx` waits for the current frame document and refreshes on runtime
  changes. `src/frame-runtime/handoff.ts` omits URL-bearing values. Inspect keeps
  editing gestures and shortcuts off the selection. ⌘L uses an existing element id,
  falling back to the frame link without stamping. Tests in `handoff.browser.test.ts`
  and `frameHandoff.test.ts`.
- On phones, one element selected with Select gives editors a layer menu, Undo, Redo and Edit.
  `MobileElementPanel.tsx` can walk to a parent or child. Edit fits the target above the controls
  and keyboard. Done restores the composition unless the person moved the camera. The temporary
  view leaves the saved camera and desktop panel preference alone. `PickedDesign` sends discrete
  style changes through the same ordinary or linked-part path as desktop. `MobileLabel.tsx` only
  replaces plain single-line text in static, unlinked markup and checks for intervening edits.
  See `mobileElementPanel.browser.test.ts`.
- The element Design tab puts type first on text selections and Fill first on a single image.
  Leading controls line height, with a bare number as a ratio. Tracking controls letter spacing,
  with a bare number in px. Both accept CSS units and `normal`. Clear to fall back to the
  stylesheet. Drag the icon or use the arrow keys to adjust, with Shift for a larger step
  or Alt for a smaller one. Inline units and token bindings survive inspection. A selection
  inside text scopes the change to its runs. See `tests/textMetrics.browser.test.ts`.
- Text color edits preserve the color’s alpha. The desktop and phone pickers edit that percentage
  separately from layer opacity. For a single plain text layer with a known solid backdrop, the
  Design panel and picker show WCAG AA contrast. The frame reports nested backgrounds and group
  opacities, and the picker compares the composites with and without ink. The target is 4.5:1,
  or 3:1 from 18pt or 14pt bold. A suggested hex changes lightness and keeps alpha. Apply it
  with a click or Enter and undo like any other color edit. The reading follows frame themes
  and token changes. Gradients, unresolved transparency, overlapping layers, mixed runs and
  unsupported effects can leave contrast unavailable. See `tests/textContrast.browser.test.ts`
  and `tests/textPaint.browser.test.ts`.
- Flex layout separates distribution from the gap between items and the gap between lines.
  With Wrap on, selecting Fill keeps the item's starting size and shares free space on each
  line. With Wrap off, Fill starts at zero. Base width or Base height edits the starting size
  of growing items without fixing their rendered dimensions. A zero base allows equal shares.
  The panel remeasures after a frame resize. Bases and gaps keep their inline units until a
  responsive rule wins. Editing one side of tokenized padding keeps the order of the other
  declarations, including logical sides. See `tests/elementPanel.browser.test.ts`.
- Repeat style (`RepeatStyle.tsx`, `lib/repeatStyle.ts`) reviews up to 100 other layers of the same
  tag and class set in the frame. The review skips hidden, locked, ambiguous and component
  targets. Plain text shares type and ink. Other groups cover background color, corner radius,
  box shadow and opacity. Check the groups and layers to include. Hover or focus a row to
  locate it. Select together discards the preview and selects the checked layers with the source.
  Apply writes differing properties and explicit inline variable bindings in one undo step.
  The sandbox (`frame-runtime/repeatStyle.ts`) previews on a temporary adopted stylesheet,
  clears it on a render or dismissal and checks the observed targets again before applying.
  An inline !important that the sheet cannot override leaves Apply available without a preview.
  Tests in `tests/repeatStyle.browser.test.ts`.
- The Inspector HTML editor (`src/hooks/use-frame-html-editor.ts`) debounces typing for 700ms.
  Switching frames or closing the panel submits the last edit immediately. Pending and failed
  drafts belong to their frame for this canvas visit. Returning to a frame restores its draft,
  and streamed HTML waits until the field loses focus and the draft has saved. Each draft saves
  against the revision shown when editing began, advanced only by its own successful saves.
  The title bar keeps failed drafts reachable during reconnects and at every width. Review
  (`HtmlDraftRecovery.tsx`) can copy or discard a draft even after deletion or loss of edit access.
  Retry uses the original revision. A refusal with identical saved HTML clears the draft without
  claiming an undo step. On conflict, editing stays local. Review shows the server's reply beside
  the draft. Applying replaces only that reviewed revision after confirmation, as one undo step.
  A newer edit requires another review. Undo and redo of a recovered draft check the current
  source against the step and send that frame revision with the write. This protection follows
  a failed Apply through further typing. A peer change stops the step. If an Undo reply is lost
  and the inverse is already present on retry, review keeps a copy without claiming Redo.
  Actor retries and their HTTP fallback return the current frame. The Inspector can compare
  that snapshot but cannot use it to advance the save base or claim history. Earlier HTML
  edits on this frame then require a source and revision check on Undo and Redo, and new
  typing starts a separate step. Both stacks retire destructive steps for this document
  and linked transfers. After an ambiguous save, Undo can restore the originals from
  Paste to Replace while keeping the pasted frames. A later Redo can delete a restored
  frame only at its recreated revision.
  An interrupted Undo requests fresh actor HTML and keeps its step while only metadata is available.
  A late save cannot clear the draft of a frame that has disappeared.
  Closing a review leaves a pending retry running without dismissing another review. If the
  canvas disappears, the not-found screen offers a read-only copy of each remaining draft.
  Links, Back and Forward ask before leaving with dirty HTML. The browser warns on unload.
  Drafts are held only for this visit.
  Tests in `inspectorAutosave.test.tsx`, `inspectorPageLoading.test.tsx`, `actorReadsClient.test.ts`,
  `navigate.test.ts` and `inspectorRecovery.browser.test.ts`.
- Rulers and guides (`src/components/Rulers.tsx`, math in `src/lib/rulers.ts`): ⇧R or the zoom menu
  toggles `<canvas>` rulers docked on the stage's top and left edges (the top bar and the floating
  chrome step in by `RULER_PX`) (remembered under
  `tondo:rulers`, hidden on phones and under ⌘.). Ticks step 1/2/5×10ⁿ by zoom; labels count from the
  selected frames' top-left, whose extent is highlighted. Dragging out of a ruler adds a guide;
  guides drag, drop back on their ruler or Delete to remove, and undo/redo (`history.ts` `guide`
  entries). Guides live in `canvases.guides` (jsonb, per page, client-generated ids), written one
  at a time through `PUT`/`DELETE /api/canvases/:id/guides/:guideId` behind `requireCanvas` and
  broadcast as `guide` room messages; page copies and canvas copies take them along (within
  `MAX_GUIDES`), a deleted page drops its guides and page undo/redo puts them back. Writes to
  one guide run in order, and a failed one rolls back only when no newer edit follows. Visible
  guides join `snapFrame` (frame move/resize, element moves), element resize and drawing points
  at the same 8-screen-px tolerance; Ctrl (⌃ on a Mac too) bypasses it on a move, and pressed or let go mid-drag drops or restores the snap and its guide at once; Alt bypasses it on a resize or a drawing point (a frame resize takes either). A print frame's trim and safe lines join them for
  what is moved, resized or drawn inside it, rulers on or off (`printSnapGuides`, Print PDF export). Tests: `rulers.fast.test.ts`, `snapGuides.fast.test.ts`,
  `guides.server.test.ts`, `guideEdits.test.ts`, `rulers.browser.test.ts`.
- Distances (`src/lib/measure.ts`, `src/lib/measureKey.ts`, `src/components/MeasureOverlay.tsx`): holding ⌥
  with Select or Inspect and something selected shows, as Figma does, red lines labelled with the distance
  from the selection to what the pointer is over. The picked elements are measured, as one box, to the
  element under the pointer in their frame (the runtime's `tondo:measure`, `measureElement` in
  `frameBridge.ts`), or to the box around the primary one (its parent, the frame for a root layer) when
  the pointer is on one of them; selected frames are measured, as one box, to another frame under the
  pointer, which is also what a picked element's frame gets once the pointer is over another frame.
  Boxes that overlap are measured edge to matching edge, boxes apart across the gap, with a dashed
  extension of the target's edge when it is off to one side (`measureBetween`, pure). The overlay lives
  in the Stage's world and reads at most once a frame, on pointer events and on changes to the canvas,
  selection or camera; nothing shows during a drag, while typing in a field, or with ⌘ / Ctrl held, and
  letting ⌥ go over the canvas does not open the browser's menu bar. Turned frames and layers are
  measured by their bounds. Tests: `measure.fast.test.ts`, `measure.browser.test.ts`.

## Selection, stacking and commands

- Each canvas visit owns an editor session (`src/lib/editorSession.ts`). `CanvasPage` opens it
  before connecting and disposes it on exit, including when returning to the same canvas.
  Start an async command with `beginMutation` in `src/lib/editorMutation.ts`. Its `submit`
  guards callbacks by visit, reconciles rejected items and reports one failure per command.
  Use `track` for ordered queues and commands that return a promise to their caller. Submitted saves may finish, but a disposed
  session must not change the new visit's history, selection, or notices. The drawing queue
  passes the original session to each task. Queued writes to the same guide, page background
  or drawing canvas stay ordered across visits. Only a visit's own saves block its undo.
  Undo waits for frame deletes, including page loading and paste-to-replace. A refused
  delete leaves the original in place and removes only that frame from the undo step.
  A frame that undo or redo could not make again (offline, refused) keeps its step for another
  try, with a notice: until it is made, the step is the only copy of it. The entry's `cameBack` holds the
  frames of its group that were made without it, so that links between them are renamed once it is.
  See `editorSession.test.ts` and `deletePageLoading.test.ts`.
- `src/lib/history.ts` records Undo steps and owns the two stacks for the visit.
  `history/replay.ts` dispatches each entry, orders dependent writes and keeps partial
  results reversible. Frame creation, deletion, updates, names and stacking live in
  `history/frameCommands.ts`. Page lists, guides and backgrounds live in
  `history/pageCommands.ts`. The command types are in `history/entries.ts`.
- Frame edits go through `src/lib/frameMutations.ts`. Use `commitFrameEdit` for a single
  optimistic patch, `commitFrameBatch` for one command across frames, and `commitFrameGesture`
  when the preview already updated the store. Undo waits for every tracked write, including
  follow-up saves. A rejected lock or visibility change rolls back only that frame and
  removes it from the undo step. Drawing edits use `commitVersionedFrame` inside the drawing queue to check the
  version before applying a reply. See `frameMutations.test.ts`.
- Stacking (`shared/frameStack.ts`): frames and standalone elements stack per page by `frames.z`
  (nullable double, migration `0043_frame_stack`; unset stacks by `createdAt`), and `canvas.frames` is kept in that order, back
  to front, on the server and in the client store, so "topmost under a point" walks it backwards.
  A new frame lands in front of its page (a frame moved to another page too; undoing a delete
  passes its old `z`). The Layers panel lists the page front first, as Figma does: dragging a
  frame or standalone row between top-level rows (or onto the list's tail, the back) and ⌥↑/⌥↓
  restack it through `restackFrame` (`PATCH /api/frames/:id { z }`, one undo step), with a `z`
  halfway between the new neighbours, renumbering the page when doubles run out of room. An
  element dropped between root rows is lifted out through `stackRoom` + `detachLayer`: a
  renumbering the drop needed is saved first and rides in the detach's own undo step (a
  `stack` entry leading the `transfer`), or stands as its own step when the lift is called off.
  `Stage.tsx` mounts frames in creation order and paints them by `z-index` inside an isolated
  layer, since moving an iframe in the DOM reloads it. Tests: `frameStack.fast.test.ts`,
  `frameStackStore.test.ts`, `layersStack.test.tsx`.
- Page background (`shared/pageBackground.ts`): a page may carry `background` (`#rrggbb`),
  kept across page-list saves the way `startFrameId` is and copied with the page and the
  canvas; `PUT /api/canvases/:id/pages/:pageId/background { color | null }` (edit role) and MCP
  `set_page_background` set it, peers get the page list. `PagePanel.tsx` is the page's own
  settings in the properties slot: with nothing selected, the rail's sliders icon opens it
  (`pagePanelOpen`, kept until closed) in place of the frame Inspector, as Figma's Design panel
  shows "Page" then; its Background `ColorField` edits the active page, one undo step
  (`page-background` history entry).
  `src/lib/paper.ts` resolves the paper a page shows (its color, else the theme) and its tone;
  `Stage` paints it and a standalone drawing takes its ink from that tone.
  Tests: `pageBackground.fast.test.ts`, the background cases in `storePages.test.ts`, `pages.server.test.ts`
  and `guideEdits.test.ts`.
- Selection keys (`src/lib/selectionKeys.ts`, chords in `src/lib/keys.ts`), as Figma binds them: ↩
  goes into the selected frame or element (its first layer), ⇧↩ back out to the parent (a root
  layer's parent is the frame; a standalone shape has none), Tab / ⇧Tab to the next or previous
  sibling (frames walk the page's stack the way the Layers panel lists it, wrapping), ⌘A takes
  every unlocked frame on the page or every unlocked sibling of the picked element
  (`store.pickElements`), and ⌘] / ⌘[ step the picked elements, together, or the selected frame
  forward or backward, ⌘⌥] / ⌘⌥[ to the front or back (`reorderElements` / `reorderLayers`,
  `restackFrame`), one undo step each. A picked standalone shape is its page's row: Tab, ⌘A and
  the brackets treat it as a frame. ⌘A, inverse selection, marquee selection, group drags,
  delete and Paste to Replace respect both the frame lock and the shape's lock (`isStackLocked`).
  In the Layers panel ⇧/⌘-click on a
  top-level row (frame or canvas shape) adds it to the selection or drops it, as ⇧-click does on the canvas,
  and ⌫ in the tree deletes every selected one. ↩ and Tab act only when no control has the keyboard (`isControlTarget`) and
  something is selected, so buttons, menus and the Layers tree keep theirs. The bracket chords are
  read by `code` too, since ⌥ changes the typed character on macOS. Tests: `selectionKeys.test.ts`.
- Arrows move unlocked layers, standalone shapes and frames by one design pixel, or ten with Shift.
  Repeats preview immediately and save as one undo step per adjustment. A 600 ms pause, a selection walk
  or a new command separates runs. A standalone root moves with its frame. Tests include
  `frameNudges.test.ts` and `keyboardNudges.browser.test.ts`.
- Canvas commands (`src/lib/actions/`): every editor command is one entry in `registry.ts` (id,
  label key in the `actions` catalog, menu and section, chords, `edit`, `enabled`, `checked`,
  `run`), and the keyboard (`dispatchActionKey`, called first by `CanvasPage`'s keydown), the ⌘K
  palette (`CommandPalette.tsx`), the main menu off the bar's Tondo mark (`MainMenu.tsx`: Go to files, then File,
  Edit, View, Object, Text, Arrange, Help) and the ⌃⇧? sheet (`ShortcutsSheet.tsx`) all read it.
  The palette leads with commands for the current page or selection. Both searches match localized
  and English labels, menu names and platform shortcuts (`actions/search.ts`). An unavailable match
  explains its requirement and retains its place on Enter. Arrows walk the options, Alt with an arrow
  skips to another group. Only an explicit choice adds unmatched text to the agent's existing draft.
  Escape returns focus to the opener. The shortcut sheet includes tools and General commands and can
  look up a pressed chord without running canvas or desktop commands. It explains which tools
  require more access. Arrange checks unlocked layers, including ancestor locks, and standalone
  shapes' own locks when showing and running an action. A multi-selection with only one movable
  layer cannot align it in its parent. Tests: `commandPalette.browser.test.ts`, `actionSearch.test.ts`.
  The layer right-click menu (`ElementContextMenu.tsx`) is mostly registry rows (`ActionMenuItem.tsx`),
  ordered as Figma's and Paper's (select, clipboard with a Copy/Paste as submenu, structure, stacking,
  flip, visibility); a right-click inside a multi-pick keeps it. A Layers row opens the same menu the canvas
  does (a shape's row too). No menu renames: a Layers row is renamed by a double-click. With several canvas shapes
  selected, a shape's Copy and Cut take them all, as ⌘C and ⌘X do (`cutFrames`). A selection of several frames
  or standalone shapes has no active layer inside one of them. Dragging moves them together. A plain click
  on a surface narrows the selection to that frame and picks the layer there. A late click reply cannot take the selection
  back (`drawingMove.browser.test.ts`, `canvasClipboard.browser.test.ts`, `elementContextMenu.browser.test.ts`).
  Frames and standalone shapes get Move to
  page (`MoveToPageMenu`). ⌘L copies a link and ⇧⌘C a PNG of the selection.
  `CanvasPage` lends the registry its modals and panels as the `ActionHost`. Chords (`chords.ts`)
  are `mod` (⌘ on a Mac, Ctrl elsewhere), ⌥ chords by `code`, `macOnly` / `notMac` per platform (⌘Y
  is outlines on a Mac, redo elsewhere), `global` for the two that act from fields (⌘K palette, ⌘/
  agent; a bare `/` opens the agent outside fields). Menus, modals, composition and already handled keys
  take precedence (`canvasKeyOwnership.test.tsx`). A chord whose command is disabled or finds
  nothing falls through to the browser. ⌫, Esc, ↩/Tab and the arrows stay in `CanvasPage`'s own
  handler (their rules are shown, `hintOnly`), and so does ⌘N, New canvas, which the desktop app
  answers on every page and a browser never hands the page ([RELEASE.md](../RELEASE.md)). What the commands do lives in `edits.ts`: align /
  distribute / tidy / pack (`arrange.ts`, pure geometry) move frames as one undo step
  (`patchFrames`) and layers through the runtime's `move` geometry edit; ⌘G / ⌥⌘G wrap sibling
  layers in a `div` (carrying a flex parent's flow; grid children are refused; a frame edited while
  its layout is read is left alone) and ⇧⌘G / ⌘⌫ unwrap (`groupElements` / `ungroupElements` in
  `layers.ts`); ⇧A makes a box a flex container, or wraps the pick in one, turning the space between
  the layers into `gap` and dropping their flow margins so nothing moves; ⌥⌘C / ⌥⌘V copy and paste
  computed looks (`tondo:computed`), text styles only between text layers; ⇧⌘V / ⇧⌘R paste over or
  replace the selection from the canvas clip (a frame goes only once all its replacements land; one
  undo step, a single `transfer` (`replaceFramesTracked`), so undo never removes a replacement
  before its original is back; tests in `replaceFrames.test.ts`). Frame clips keep source IDs.
  Paste, duplicate and ⌥-drag use `copiedFrames.ts` to point prototype links within each copied
  group at the new frames before recording history. Undo and redo relink recreated groups too.
  ⇧⌘U links (`setElementLink`: an
  image or SVG is wrapped in the link, other layers' content is); ⌃C is the EyeDropper. ⌘F / ⌥⌘F open
  Find in the Layers tab (above, under the canvas's links).
  View toggles: ⇧' / ⇧C / ⌥⌘\ switch the view options (pixel grid, comment pins, cursors),
  ⌘Y outline mode (an adopted sheet in each frame's
  runtime, never saved or exported), ⌥L collapses the Layers tree. N / ⇧N zoom to the next frame in
  reading order, Home / End bring it into view, PgUp / PgDn change page. Tests:
  `actionRegistry.test.ts` (no chord bound twice per platform, nor over a tool key),
  `actionChords.fast.test.ts`, `arrange.fast.test.ts`, `groupLayers.test.ts`.

## Prototypes

- Prototypes (`.context/specs/prototyping.md`): interactions are `data-tondo-on` /
  `data-tondo-action` (or the JSON `data-tondo-interactions`) attributes in frame HTML, parsed by
  `shared/prototype.ts`, whose parser the frame runtime bundles too (`src/frame-runtime/proto.ts`). `PrototypePlayer.tsx`
  (Play, and the full-page `/c/<id>/proto`, which a signed-out visitor plays too while the canvas is shared by link) runs them with Web Animations transitions, under the
  desktop tab strip (`--app-inset`), its controls in a bar above the screens (never over the design), scaled by the viewer's pick
  (`screenLayout`, remembered under `tondo:proto-scaling`). Auto, the default, fits ordinary screens
  whole and fits pages taller than a 20:9 phone to the width, never enlarging either. Explicit
  Fit still shows the entire screen. Fit width and Fill can enlarge it. Back restores the
  player's scroll position for that visit. A new visit starts at the top. A screen larger than the player scrolls
  in the player's own scroller, and a wheel no box of the screen can take is handed to it
  (`tondo:proto-wheel`, `wheelRelay.ts`), since a gesture that began on the screen's document (one
  a little longer than its frame) stays there and the screen stopped. Under the screens, Figma's ‹ n / N › pager steps through the frames of the shown screen's page in reading order (`pagerPlace`); its strip is kept even with nowhere to step. A click on the space around the screens hides the bar and the pager, keeping their room so the screens stay put, and a click there or in their room brings them back; the
  Prototype tab and `PrototypeOverlay.tsx` edit and draw them (every link while no frame is
  selected; with one selected, or an element picked in it, only the links into and out of it, as
  Figma does); MCP has `get_prototype` and
  `set_prototype_start`. `tests/prototype.browser.test.ts` drives the player in Chromium.
- In Prototype mode, Add interaction and the destination field open a searchable frame list.
  Hover or use the arrow keys to highlight a target on the current page. Enter commits the
  choice, Escape cancels. Page and reading-order position distinguish namesakes. The handle
  rewires the first click the player would run, keeping its action, motion, overlay settings
  and other triggers. An existing non-frame click needs an explicit change in the inspector.
- Test from here opens the selected frame in the editor's player. The pager identifies the
  screen and top overlay, with their page and position in the jump menu. Following a broken
  link keeps the current design in place and shows the missing ID. Back to editor returns to
  the selected element. See `tests/prototypeWorkflow.browser.test.ts` and
  `tests/prototypeAuthor.browser.test.ts`.
- Left and right arrows step the pager when the design has no use for them. The player asks
  the screen for an authored key action first. With focus in the iframe, `keyRelay.ts` waits
  for the design's handlers and relays unclaimed arrows over the runtime port. Fields, horizontal
  scrollers, open overlays and comment mode keep their keys.
- Export → Presentation link uses the same live player and canvas permissions. Repeated `slide`
  parameters set the order, with an optional `frame` to resume a visit. `presentationSlides`
  filters missing, repeated and hidden frames. An empty or over-limit list shows an unavailable
  state. The bottom pager and thumbnail menu keep the original slide numbers. Unavailable
  positions show no name or image and the arrows skip them. On live removal, reload or history
  navigation to a missing slide, the player replaces that visit with the next available slide
  or the nearest previous one. The URL keeps the full sequence so restored slides rejoin in
  place. Restart returns to the first available slide. Each presentation starts at Auto without
  changing the viewer's saved scaling.
  Authored navigation stays within the list. Visible overlay frames can still open above a slide.
  Tests in `presentation.browser.test.ts`, `presentationContinuity.browser.test.ts`,
  `mobileGuestSheet.browser.test.ts` and `prototype.test.ts`.
- MCP and the Orbit share the `get_prototype` reader (`server/prototypeIndex.ts`). It snapshots
  frame order, names, flow starts and documents in one turn. One worker expands compact instances
  and scans changed documents in batches. A 16 MiB cache holds up to 8,192 encoded scan results
  keyed by the loaded document, including negative results. A rerender or reload gets a new key.
  Each report resolves target names and missing frames against its own snapshot. Concurrent callers
  share a scan of the same documents. Up to two revisions per canvas and eight scans overall can
  be pending. A scan has 30 seconds, including queue time. The worker refuses more than 8,388,608
  characters of indexed interaction data per report before the request thread decodes it. The caller
  can retry when busy or on worker failure. Tests in `tests/prototypeIndex.test.ts` and `tests/prototypeMcp.test.ts`.
- The player’s full screen button and F cover the tab strip. A screen's own key:f has priority.
  Escape and closing the player leave full screen if it began during playback. A window already
  in full screen when playback started stays there (`usePlayerFullScreen`).
- A mouse's Back and Forward buttons (`src/lib/sideButtons.ts`, `sideButtonStep` in `shared/prototype.ts`) never
  move the browser's history on a canvas, as in Figma: there it is the pages opened before (in the desktop app,
  the last tab). `CanvasPage` and the player refuse the step in the page's document (`takeSideButtons`), and the
  frame runtime in a frame's own (`proto.ts`: a text edit, a playing screen), on `mousedown`, `mouseup` and
  `auxclick` alike. In the player Back steps the prototype (closes an overlay, else one screen back)
  and Forward does nothing; on the full-page route Forward is the history's, and Back is too while an earlier
  screen is behind (by the entry's depth, which a reload and Restart keep, not the player's stack), leaving from
  the first screen in a browser but not in the desktop shell (`sideButtonMove` in `src/lib/prototypePlayer.ts`).
  A screen sends the step over a private port the player hands its runtime (`side-button`, as the editor's keys
  travel), never as a window message, so a design's script cannot move the page's history. Tests: `sideButtons.browser.test.ts`, the Back
  button cases in `prototype.browser.test.ts`, the side-button case in `prototype.test.ts`.
