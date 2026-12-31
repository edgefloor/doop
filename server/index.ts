import { startDiagnostics } from './orbit/diagnosticStore.ts'
import { env } from './env.ts'
import http from 'node:http'
import { startLiveActivityDelivery } from './liveActivities.ts'
import * as imageDescriptions from './imageDescriptions.ts'
import { reportError } from './errorReports.ts'
import { extensions } from './extensions.ts'
import { startAccessChecks } from './realtime/access.ts'
import { broadcast } from './realtime/broadcast.ts'
import { startRoomEviction } from './realtime/pages.ts'
import { startPresenceExpiry } from './realtime/presence.ts'
import { attachRealtime } from './realtime/server.ts'
import { installShutdown } from './shutdown.ts'
import { createApp, mountFallbacks } from './app.ts'
import { bootstrap, reportAgentConfig } from './bootstrap.ts'
import { wireServices } from './wiring.ts'
import { startBackfills, startBackgroundJobs } from './background.ts'

const PORT = env.PORT
const HOST = env.HOST

const data = await bootstrap()
startDiagnostics()

/* image descriptions for agents: recover the backlog and listen for new assets. */
void imageDescriptions.startImageDescriptions(broadcast)

/* One stray rejection must never take down the multiplayer server: Node's
   default is to exit, which turned a single aborted analytics upload into
   sitewide 502s (2026-08-20). Log loudly instead — a real bug shows up here
   as a stack trace, not an outage. */
process.on('unhandledRejection', (reason) => {
  reportError(reason, { where: 'process.unhandled_rejection', handled: false })
})

const shutdown = installShutdown()

startAccessChecks()
startPresenceExpiry()
wireServices()

const app = createApp(shutdown.trackRequests)
startLiveActivityDelivery()
/* This deployment has no signed desktop update feed. */
app.get('/desktop/latest.json', (_req, res) => res.sendStatus(204))
for (const extension of extensions) await extension.mountAppRoutes?.(app)
mountFallbacks(app)

const server = http.createServer(app)
const wss = attachRealtime(server)
shutdown.attach(server, wss)

server.listen({ port: PORT, host: HOST }, () => {
  const displayHost = HOST?.includes(':') ? `[${HOST}]` : (HOST ?? 'localhost')
  console.log(`⟡ Tondo server     http://${displayHost}:${PORT}`)
  startRoomEviction()
  startBackfills(data)
  console.log(`⟡ mcp endpoint      http://localhost:${PORT}/mcp`)
  console.log(`⟡ websocket         ws://localhost:${PORT}/ws`)
  reportAgentConfig()
  startBackgroundJobs(() => wss.clients.size)
})
