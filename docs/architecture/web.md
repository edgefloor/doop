# Web architecture

[← Tondo](../../README.md)

## Entry points

See the [system overview](README.md) for diagrams and storage details.

```
server/            Node 26 (runs the TypeScript directly) — one process on :4400
  index.ts         Express REST API + ws rooms + presence + static serving (prod)
  store.ts         In-memory canvas/frame state (hot path), write-through to the DB
  db/              Drizzle schema + PGlite/Postgres connection + migrations
  actions/         Shared mutations: broadcast + activity log + agent presence + streaming reveal
  mcp.ts           MCP server (@modelcontextprotocol/sdk), stateless streamable HTTP at /mcp
  guide.ts         The agent guide (get_guide) and the shared prototype/design doctrine
  resident.ts      Orbit uses agentModel.ts to select a credential for each run
  auth.ts          better-auth: email/password, SSO, Google/Microsoft/Apple, MCP OAuth
  automations.ts   Scheduled and approval-triggered workflows
  extensions.ts    Registry for the Linear and Slack integrations (server/linear, server/slack)
  tondo/           Whop sign-in, membership, seat access and protected media
shared/            Types and logic shared by server and client (ws protocol, prototypes, pages)
src/               React + Vite + zustand client on :4300
  pages/           Route-level screens (Home, CanvasPage, Settings, Automations…)
  components/      Canvas editor and app UI; components/ui/ holds every styled primitive
  styles.css       Design tokens, the base reset and keyframes
desktop/           Tauri desktop app (macOS, Windows)
ios/               SwiftUI iPhone and iPad app
claude-extension/  Claude Desktop extension (.mcpb); cursor-plugin/ and chatgpt-plugin/ beside it
public/tondo-sync.js  The design-sync snippet
```

### Styling

Tondo's look is a component system, not a stylesheet. `src/components/ui/` holds the
primitives — `Button`, `Input`, `Badge`, `Card`, `Panel`, `Modal`, `Menu`, `Toolbar`,
`Segmented`, `Dash*` and the rest — each a Tailwind + [CVA](https://cva.style) recipe bound
to the tokens in `styles.css`. Screens compose those; they don't re-describe borders,
shadows or type scales. If a pattern shows up twice, it belongs in `ui/`.

`src/styles.css` is deliberately small: the `:root` tokens (`--ink`, `--paper`, `--brand`…),
their `@theme inline` mapping onto Tailwind names, the base reset, and the `@keyframes`
utilities cannot express. Components reference those animations by name, so the names are
API. `--breakpoint-md` (900px) is the mobile boundary and `useIsMobile()` matches it in JS —
change them together.

Frame HTML renders in `<iframe sandbox="allow-scripts">` — scripts run, but no same-origin access and
no reach into the app. Each iframe loads a small bootstrap once; new HTML is `postMessage`d in and
**DOM-morphed in place** (`src/frame-runtime/morph.ts`), so updates and streaming ticks never white-flash
the frame with a full document reload. Changed `<script>`s re-execute; unchanged styles/fonts are
untouched. The realtime layer is plain JSON over a per-canvas WebSocket room;
REST/MCP mutations are broadcast to the room by the shared actions layer, so human and agent edits go
through identical plumbing.
