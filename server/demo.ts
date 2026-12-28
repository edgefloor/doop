import { TONDO_MARK } from '../shared/tondoMark.ts'
import { TONDO_ATTR } from '../shared/tondoAttrs.ts'
import { DEFAULT_ROLE_NAME } from '../shared/agents.ts'
import * as actions from './actions.ts'
import { runCanvasWrite } from './canvasWrites.ts'
import { runOperation } from './workBudget.ts'

/**
 * The "Orbit" demo agent: a scripted replay that streams a pre-authored
 * welcome frame through the SAME machinery real agents use (status → task,
 * presence, streamed artwork, activity feed). No LLM involved — it's the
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

// The same die as the compact Tondo mark. Each impression is a separate,
// recolourable path. Send complete shapes, not fragments of a path.
const impressions = ['#fd492b', '#ff91bf', '#ffbd12', '#2838e7'].map(
  (fill, index) =>
    `<svg viewBox="0 0 120 120" ${TONDO_ATTR.name}="Dough ${index + 1}" xmlns="http://www.w3.org/2000/svg"
       style="left:${57.7 + index * 3.33}vw;top:${23.8 - index * 3.55}vw">
       <path fill="${fill}" fill-rule="evenodd" transform="rotate(${index * 22 - 60} 60 60)" d="${TONDO_MARK}"/>
     </svg>`,
)
const invitation = [
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing:border-box; margin:0 }
body { padding:4vw; overflow:hidden; background:#ffebac; color:#191817; font:2.1vw/1.1 Arial,sans-serif; letter-spacing:-.07vw }
header, footer { display:flex; align-items:center; justify-content:space-between }
header { padding-bottom:1.75vw; border-bottom:.2vw solid }
b { font-size:3.3vw; letter-spacing:-.2vw }
h1 { margin:6.8vw 0 0 -.7vw; width:47vw; font-size:15.4vw; letter-spacing:-1.05vw; line-height:.98 }
svg { position:absolute; width:26.67vw; overflow:visible; pointer-events:none }
path { pointer-events:visiblePainted }
footer { position:absolute; bottom:4vw; width:92vw; padding-top:2vw; border-top:.2vw solid }
</style></head>
<body>
<header><b>tondo</b><span>Design Week &nbsp; / &nbsp; Lisboa</span></header>
<h1>Open Studio</h1>`,
  `<footer><strong>14 Sep &nbsp; 16:00–21:00</strong><span>Atelier 04 &nbsp; · &nbsp; Marvila</span></footer>`,
  ...impressions,
  '</body></html>',
]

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
      input: { name: 'Welcome to Tondo', x: 120, y: 120, width: 896, height: 560, html: '', demo: true },
      actor,
    }),
  )
  if (!frame) return

  for (const [i, chunk] of invitation.entries()) {
    const done = i === invitation.length - 1
    await runOperation('demo chunk', canvasId, () =>
      runCanvasWrite(canvasId, {
        type: 'append-frame-html',
        frameId: frame.id,
        chunk,
        actor,
        start: i === 0,
        done,
      }),
    )
    if (!done) await sleep(280)
  }

  await actions.setAgentStatus(canvasId, actor, 'Open Studio is ready to edit')
  await sleep(900)
  await actions.setAgentStatus(canvasId, actor, '') // clear: completes the task, presence expires on its own
}
