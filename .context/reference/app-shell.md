# App shell and frontend

Behaviour notes, read on demand (not auto-imported). Each entry says how the feature works now: when a change
alters it, edit the entry in place rather than appending, and leave dates and PR numbers to git. Index of every
page: [INDEX.md](INDEX.md).

## App shell

- Frame runtime (`src/frame-runtime/`): the script every frame iframe runs (morphing posted HTML in,
  hit testing, text editing, styles, the key relay, prototype triggers), written as TypeScript modules
  and type-checked and linted with the rest of `src/`. `vitePlugin.ts` (registered in `vite.config.ts`,
  so dev, `vite build`, vitest, the fixture build and Storybook all get it) bundles `main.ts` with
  esbuild into one strict IIFE served as `virtual:frame-runtime`, and `FRAME_BOOTSTRAP`
  (`src/lib/frameRuntime.ts`) inlines it in each frame's `srcdoc`: frames stay sandboxed
  (`allow-scripts`, no same origin), so the script is never loaded from Tondo's origin. Every frame
  compiles its own copy. A morph leaves alone a `<style>` or `<link>` a design script wrote into the head
  itself (Tailwind's Play CDN, CSS-in-JS): such a script writes it once, so taking it out left the design
  unstyled on the canvas. A save leaves those styles out of the frame's HTML (`serialize.ts`), and a copy that
  arrives in the HTML anyway is taken as the one already there (`morph.ts`, `tests/frameRuntimeScriptStyles.browser.test.ts`). A production build (Vite's `isProduction`: `vite build`, the fixture build,
  `build-storybook`) minifies it, local names included, and fails if a character above U+00FF is left
  in it (V8 would hold the script as a two-byte string and compile it slower); the dev server, vitest
  and Storybook's dev server keep it readable. Every module
  only declares; `main.ts` sets everything up in one order, since listeners on one target run in the
  order they were added. `channel.ts` pins the intrinsics the key relay and the command check rely on
  when it is evaluated, before any design script runs; the runtime's own timers come from
  `timers.ts`. The dev server rebuilds the script when one of its sources changes. Tests:
  `frameRuntimeBuild.fast.test.ts`, `frameRuntimeCss.fast.test.ts` and the `*.browser.test.ts` files that drive
  frames.
- The mobile stage requests bounded image loading. Before importing a subtree, `imageQueue.ts` holds
  back the image and picture sources. Each document starts two eager image decodes at a time and
  releases stalled slots after eight seconds. Native lazy images retain browser scheduling.
  Text updates keep unchanged images in place. Saves restore queued sources in the serialized copy.
  Exports fall back to the server while sources are queued. See `frameRuntimeBody.browser.test.ts`.
- Chromium shell (the macOS and Linux apps): `desktop/src-tauri-chromium` builds the same sources (its
  `[[bin]]` and build script point into `desktop/src-tauri`) on Tauri 3.0.0-alpha.7 with
  `tauri-runtime-cef` 3.0.0-alpha.8 (CEF 156, Chromium 156), so frame iframes render out of the
  editor's process. Same name, bundle id and executable as the WebKit app it replaces, so the
  WebKit app updates into it. Linking the CEF runtime makes `build.rs` set `cfg(chromium)`, which
  selects the runtime in `main()`. The profile lives in `com.edgefloor.tondo.desktop/cef` under
  Application Support on macOS or the XDG data directory on Linux (`cef-dev` for debug
  builds). Only macOS migrates WebKit cookies and localStorage (`src/webkit_migration.rs`). Menu
  types go through `ShellRuntime`. Run it with `bun run dev:chromium` or `build:chromium` in
  `desktop/` (Tauri 3 CLI, needs cmake + ninja); see `desktop/README.md`.
  On macOS the release build uses its own `tondo Safe Storage` keychain item for cookies.
- The prototype player requests native full screen in the desktop shell
  (`src/lib/fullScreen.ts`, Tauri's `setFullscreen` and `core:window:allow-set-fullscreen`).
  In browsers and shells without that grant the player requests full screen on the document
  so portalled menus stay visible. The player tracks the system menu and browser exits through
  window resize and `fullscreenchange`. See `fullScreen.test.ts` and `prototype.browser.test.ts`.
- Interface language (`src/lib/i18n/`, no library): English (`en/`, the source catalog, one
  `as const` namespace per area), Brazilian Portuguese (`pt-BR/`), Simplified Chinese (`zh-CN/`)
  and Russian (`ru/`). Translations use `Catalog`, so a missing key fails typecheck.
  Components call `useT()` and `t('namespace.key', vars)`; `{name}`
  placeholders are type-checked. `Intl.PluralRules` selects `one`, `few`, `many` or `other` by
  `{count}`. Missing plural forms use `other`. A key kept
  in a table is a `PlainMessageKey` translated at render. The active language is this browser's pick
  (`tondo-locale` in `localStorage`, Settings -> General), else the server's
  `DEFAULT_LOCALE` (`GET /api/locale-config`, asked once before React mounts), else `en`; the list
  lives in `shared/locales.ts`. `tests/i18n.test.ts` checks every catalog against English. Screens
  not yet converted still render English. Integrations can extend the tools catalog in each language.
- Canvas previews (`shared/canvasPreview.ts`): the frame dashboards, ⌘K, Automations and Admin show for a
  canvas is the one picked with "Set as thumbnail" (frame menu, `PUT /api/canvases/:id/thumbnail`, MCP and
  resident `set_canvas_thumbnail`; `canvases.thumbnail_frame_id`), else the first frame of the first page in
  reading order (hidden frames and standalone shapes skipped, demo frames only when nothing else is there).
  Telling a standalone shape apart takes its HTML, so the server works it out (`pickPreviewFrame`, which reads
  only the frames of the first page with a candidate) whenever a canvas is saved or a load reads frames, and
  stores it (`canvases.preview_frame_id`, migration 0061); while one of those frames is out of memory the
  preview stays as it was, except right after the thumbnail changed, when they are read first; a canvas not loaded since previews were
  stored shows its most recently edited frame; one worked out with nothing to show (every frame hidden or a
  standalone shape) is stored as '' and shows no preview. The web app shows no frame count; `/api/canvases` keeps `frameCount` for the shipped iOS and Android apps, MCP `list_canvases` dropped it. Tests: `canvasPreview.fast.test.ts`,
  `canvasThumbnail.server.test.ts`, `canvasThumbnailMcp.test.ts`.
- Home (`src/pages/Home.tsx`) offers a blank canvas, Import and Start with a design. The gallery
  (`StarterGallery.tsx`, `src/lib/starterDesigns.ts`) also appears inline on All canvases with
  zero or one visible canvas and in empty writable personal or workspace locations. Arriving
  from the first invitation via `?start=design` puts it above the list for that visit. Palette
  choices recolour the local HTML and SVG before creation. Opening a design saves that preview
  as a normal editable frame in the selected destination without needing an agent. If the
  frame request fails, Retry checks the same canvas and only writes if it is still empty. Import
  opens the chosen source on a new canvas via `?import=<source>`.
  The Ask Orbit button uses a static `OrbitMark`. Click it or press ⌘/ to reveal `HomeHero.tsx`.
  The open preference syncs across tabs under
  `tondo.home.prompt-box-hidden` and in Settings → General. Unsent briefs stay in session storage
  per account and scope. With no available allowance or model the composer offers connection setup.
  Sending creates a canvas named from the brief (`src/lib/homePrompt.ts`), queues the requested
  number of drafts on its first board card and opens it. A brief that fails to queue goes to the
  canvas composer as a draft.
  Recent shows up to eight canvases in the current listing from the last 32 canvas IDs opened
  on this browser per account. Back uses the originating history entry to restore the sort, scroll
  position and focus on the opened tile or row. Tests include `homeJourney.browser.test.ts`.
  `GET /api/canvases` lists the canvases a person has for good, newest change first, from Postgres
  (`listedCanvasesFor`; how in accounts-and-billing.md, "Where access is read"), its name, last change, frame
  count and preview from the server's copy, and adds `people` (owner, then members) for the tiles' avatar stacks
  and the agents and open tasks of each (`agentWorkOf`, agents.md). The other counts and lists of canvases read
  the rows too (`server/canvasRows.ts`): the Community gallery (`GET /api/community`; its columns, `published_at`,
  `description` and `category`, are written only by a listing change, `PUT`/`DELETE /api/canvases/:id/publish`
  through `persist.writeCanvasListing`, and by closing a workspace's sharing, never by a content save: stored before
  memory changes, refused with a 503 `access_not_saved` when Postgres does not take it, like an access change), Admin's canvas index, stats and per-account counts, a
  workspace's and a folder's canvas count (a folder is deleted only when its rows say it is empty) and the
  first canvas `/api/welcome` lands on; the name, last change, frames, preview and copy count of a canvas the
  server holds come from its copy. A notice for many canvases (a library published, custom agents changed)
  goes to the canvases with a room open.
  The rail is `src/components/AppRail.tsx`, mounted by Home, Automations, Integrations, Community and
  Workspace alike (a page's own group goes in as children; Settings and Admin draw their own rails from
  the same `ui/dash.tsx` parts); it owns
  the ⌘K search palette (`CanvasSearchModal.tsx`), the connect-an-agent modal and the collapsed
  narrow state (remembered in `localStorage` under `tondo-rail`). Search ranks title matches first,
  then matches across title, workspace, visible folder path and owner, preserving edit order within each rank. Pasted
  canvas links resolve only against the accessible list outside local Trash. Arrows, Page Up/Down
  and scrolling reveal more than the first 24 results. Tests include `canvasSearch.fast.test.ts`
  and `canvasSearch.browser.test.ts`. Every full-width rail, Settings and
  Admin included, ends on `RailFooter`: the desktop-app card, Feedback, Upgrade to Pro and the account
  row, face, name and an up/down chevron, all one trigger for the account menu (`AccountMenu named`; the
  narrow rail keeps the face alone).
  Home Trash (`CanvasTrash.tsx`) hides only for this account in this browser. The IDs in
  `tondo.trash.<userId>` are intersected with the current listing and shown most recently hidden
  first. Moving offers Undo. Restore leaves folder, sharing and pins alone and offers Open canvas.
  Home search can carry a query into Trash when there are hidden matches, never opening one from
  the palette. The listing gives the viewer only folder names they may see and the server's
  management decision. Home sends the reviewed `updatedAt` with permanent deletion. The server
  rechecks management rights and refuses a changed version with 409. Successful deletion and
  folder renames tell affected Home sessions to refetch through the existing canvases event.
  Restore checks a fresh list before changing local IDs or offering Open. Component saves advance
  the canvas timestamp. Deletion holds the local write guard from the locked check through commit.
  Home keeps the selected view in `/?scope=` (`mine`, `shared`, `trash`, `ws:<id>` or `ws:<id>/<folderId>`, with
  `/` for All canvases). Signing in returns to the Home link. Creating an account there still opens the
  first canvas. A missing folder falls back to its workspace, a missing workspace to All canvases.
  Only `?workspace=new` opens the creation dialog once.
  The workspace in view opens under its row with All canvases, folders and the panes its role allows
  (`workspacePanesFor`). Workspace (`/w/<id>`), Settings and Admin keep the selected section in `?pane=`.
  `useUrlParam` reads these choices on reload, Back and Forward. Picking a different section adds a history
  entry, correcting a stale link replaces it (`tests/dashboardNavigation.browser.test.ts`).
  The rail keeps the last lists it drew (`lastLists`), so a page change does not
  blink its rows out, and fades only when collapsed or expanded. Home warms the Workspace page's
  detail while a workspace's canvases are in view (`src/lib/workspaceCache.ts`), so its panes draw on
  the first frame instead of a skeleton; the page refetches on arrival.
- Error boundaries (`src/components/ui/error-boundary.tsx`): a render error unmounts everything up to the nearest
  `ErrorBoundary`, which shows one line in the failed area's place ("This couldn't be shown", Retry) and reports it:
  to the console and to PostHog (`captureCaughtError`, with the component that threw), once per repeated failure.
  React keeps a caught error from `window.onerror`, so the exception autocapture would miss it. Where they sit:
  inside every `Panel` and `PanelTabPanel` (the panel keeps its place, the others and the composer keep running),
  around the canvas page's floating chrome (a panel that fails in its own body), each frame in the Stage's
  `FrameStack` (`FrameFailed` keeps the frame's box; a new version of the frame retries by itself) and the app
  root. Tests: `errorBoundary.test.tsx`.
- Activity feed (`ActivityList` in `src/components/ActivityPanel.tsx`, the Activity tab): each line is written to
  `activity` (`persist.saveActivity`) and sent to the canvas's room (`activity`) when its operation commits; the
  server keeps none in memory and boot reads none. The tab reads the canvas's newest `ACTIVITY_SHOWN` (100) from
  `GET /api/canvases/:id/activity` the first time it is shown after the room joins (`activityRead` in the store; an
  answer from an earlier join, `activityJoin`, is dropped), and joins them with the lines the room sent meanwhile.
  The route loads no frame HTML and waits for the canvas's lines still being written. The room's `init` carries an
  empty `activity`, for a browser from before. Home's feed (`GET /api/home/activity`) is one query over the
  canvases the person can see, each one's newest few first (`persist.readRecentActivity`), named as their rows name
  them (`canvasNamesFor`, which reads no frames); both read through the `(canvas_id, at)` index. Tests: `activityOnDemand.server.test.ts`.
