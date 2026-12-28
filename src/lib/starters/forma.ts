import { TONDO_ATTR } from '../../../shared/tondoAttrs'

// A fan of record sleeves. Each turns on its own centre and the spindle.
const sleeves = Array.from(
  { length: 38 },
  (_, i) =>
    `<rect x="187" y="28" width="250" height="283" rx="53" transform="rotate(${i * 6 - 142} 270 250) rotate(${i * 2} 312 170)"/>`,
).join('')

export const forma = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
* { margin:0; box-sizing:border-box }
body { background:#15141a; color:#fff9ec; overflow:hidden; padding:0 4vw; font:1.55vw/1.2 Arial,sans-serif; letter-spacing:-.03em }
header,nav,footer,section { display:flex; align-items:center }
header { height:9vw; justify-content:space-between; border-bottom:.1vw solid #77767c }
header svg { width:5vw }
nav { gap:3vw }
button { border:0; border-radius:4vw; background:#e6fd89; color:#15141a; padding:1.1vw 1.8vw; font:inherit; font-weight:bold }
main { width:fit-content; position:relative; margin-top:9.5vw }
h1 { width:fit-content; max-width:91vw; margin-left:-1vw; font:bold 14.4vw/.94 Arial,sans-serif; letter-spacing:-.97vw }
p { width:26vw; margin-top:2.2vw; font:3.2vw/1.08 Arial,sans-serif; letter-spacing:-.16vw }
figure { position:absolute; width:50vw; left:47vw; top:13.6vw }
figure svg { width:100%; overflow:visible; pointer-events:none }
footer { position:absolute; left:4vw; bottom:4vw; gap:3.5vw; font-size:1.9vw }
section { gap:1vw }
section svg { width:2.4vw }
</style></head>
<body>
<header ${TONDO_ATTR.name}="Festival navigation">
  <svg viewBox="0 0 64 34" fill="none" stroke="#e6fd89" stroke-width="5" aria-label="Forma monogram">
    <path d="M3 32L18 2M14 32L29 2M25 32L40 2M36 32L51 2M47 32L62 2"/>
  </svg>
  <nav><span>Programme</span><span>Artists</span><span>Visit</span></nav>
  <button><span>Get tickets</span> <svg viewBox="0 0 16 16" style="width:1.55vw;vertical-align:middle" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 14L14 2M2 2H14V14"/></svg></button>
</header>
<figure ${TONDO_ATTR.name}="Sleeves">
<svg viewBox="0 0 540 500" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="foil" x1="0" x2="1" y1="0" y2="1">
      <stop stop-color="#f8ff95"/><stop offset=".18" stop-color="#ff933b"/>
      <stop offset=".39" stop-color="#ff4566"/><stop offset=".66" stop-color="#a959fc"/>
      <stop offset=".88" stop-color="#5956f9"/><stop offset="1" stop-color="#8ffde3"/>
    </linearGradient>
  </defs>
  <g stroke="#191627" stroke-width="1.25" fill="url(#foil)">${sleeves}</g>
</svg>
</figure>
<main ${TONDO_ATTR.name}="Festival identity">
  <h1>Forma</h1>
  <p>Festival of sound and visual art</p>
</main>
<footer ${TONDO_ATTR.name}="Dates and venue">
  <section><svg viewBox="0 0 32 32" fill="#e6fd89"><path d="M14 1h4v10l7-7 3 3-7 7h10v4H21l7 7-3 3-7-7v10h-4V21l-7 7-3-3 7-7H1v-4h10L4 7l3-3 7 7Z"/></svg><strong>18–21 June</strong></section>
  <span>Lisboa, Portugal</span>
</footer>
</body></html>`
