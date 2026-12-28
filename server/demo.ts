import { DEFAULT_ROLE_NAME } from '../shared/agents.ts'
import * as actions from './actions.ts'
import { runCanvasWrite } from './canvasWrites.ts'
import { runOperation } from './workBudget.ts'

/**
 * The "Orbit" demo agent: a scripted replay that streams a pre-authored
 * welcome frame through the SAME machinery real agents use (status → task,
 * presence, typewriter reveal, activity feed). No LLM involved — it's the
 * product demoing itself on a new user's first canvas.
 *
 * Trigger: markPending() at signup-canvas creation; maybePlay() on the
 * owner's first WebSocket join, so the show starts with an audience.
 */

const pending = new Set<string>() // canvasIds waiting for their first visitor

export function markPending(canvasId: string) {
  pending.add(canvasId)
}

export function maybePlay(canvasId: string) {
  if (!pending.delete(canvasId)) return
  play(canvasId).catch((err) => console.error('[demo] failed', err))
}

// A sample invitation, built from editable type and shapes. Keep everything
// local so the first frame works on an installation without internet access.
const WELCOME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing:border-box; margin:0 }
body { padding:38px; overflow:hidden; background:#fff1d3; color:#231a38; font:21px Arial,sans-serif }
header, footer { display:flex; align-items:center; justify-content:space-between }
header { padding-bottom:16px; border-bottom:2px solid }
h1 { margin:59px 0 0 -7px; font-size:115px; letter-spacing:-9px; line-height:.99 }
b { font-size:27px; letter-spacing:-1.6px }
footer { position:absolute; bottom:37px; width:684px; padding-top:16px; border-top:2px solid }
figure { position:absolute; top:131px; left:389px; width:330px; height:305px; transform:translateX(-11px) rotate(-25deg) scale(.92) }
i { position:absolute; width:173px; height:273px; border-radius:50%; background:linear-gradient(100deg,#331b64,#6355fb 44%,#ff755f 82%,#ffbc63); border:2px solid #231a38 }
</style></head>
<body>
<header><b>tondo</b><span>Design Week &nbsp; / &nbsp; 01</span></header>
<h1>Open<br>Studio</h1>
<figure>${Array.from({ length: 10 }, (_, n) => `<i style="left:${n * 17}px;transform:rotate(${n * 13}deg)"></i>`).join('')}</figure>
<footer><span>Lisboa &nbsp; / &nbsp; Atelier 04</span><strong>14.09 &nbsp; 16:00–21:00</strong></footer>
</body></html>`

const CHUNK_SIZE = 350
const CHUNK_MS = 450

async function play(canvasId: string) {
  const actor = actions.resolveActor({ name: DEFAULT_ROLE_NAME, kind: 'agent' })
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  await sleep(450) // let the room render before the show starts
  await actions.setAgentStatus(canvasId, actor, 'Drawing a sample invitation…')

  await sleep(250)
  /* through the canvas write entry (server/canvasWrites.ts), each write an operation of its
     own, as the server's other timed writes are; a failure stops the show (play's caller logs it) */
  const frame = await runOperation('demo frame', canvasId, () =>
    runCanvasWrite(canvasId, {
      type: 'create-frame',
      input: { name: 'Welcome to Tondo', x: 120, y: 120, width: 760, height: 560, html: '', demo: true },
      actor,
    }),
  )
  if (!frame) return

  for (let i = 0; i < WELCOME_HTML.length; i += CHUNK_SIZE) {
    const done = i + CHUNK_SIZE >= WELCOME_HTML.length
    await runOperation('demo chunk', canvasId, () =>
      runCanvasWrite(canvasId, {
        type: 'append-frame-html',
        frameId: frame.id,
        chunk: WELCOME_HTML.slice(i, i + CHUNK_SIZE),
        actor,
        start: i === 0,
        done,
      }),
    )
    await sleep(CHUNK_MS)
  }

  /* wait for the reveal to catch up (~500 chars/s) before signing off */
  await sleep(Math.min(20_000, WELCOME_HTML.length * 2 + 3000))
  await actions.setAgentStatus(canvasId, actor, 'Open Studio is ready to edit')
  await sleep(6000)
  await actions.setAgentStatus(canvasId, actor, '') // clear: completes the task, presence expires on its own
}
