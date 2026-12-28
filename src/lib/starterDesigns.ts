/**
 * Self-contained example documents. The chooser and the new frame use the same
 * source. Viewport units keep the typography in proportion at thumbnail size.
 * No scripts, remote assets, user input or connection to a template library.
 */
function documentHtml(css: string, content: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing:border-box; margin:0 }
body { font:1.55vw/1.35 Arial,sans-serif; overflow:hidden }
header,footer,.row { display:flex; align-items:center; justify-content:space-between }
${css}
</style></head><body>${content}</body></html>`
}

const forma = documentHtml(
  `
body { background:#211b31; color:#fff1dc; padding:3.6vw 4.5vw }
header { border-bottom:.1vw solid #a69da4; padding-bottom:2vw; font-weight:bold }
h1 { margin:8vw 0 1.7vw -1vw; font-size:15vw; letter-spacing:-1.1vw; line-height:1 }
p { font-size:2.4vw; letter-spacing:-.07vw }
figure { position:absolute; z-index:-1; left:49vw; top:11vw; width:46vw; height:46vw }
i { position:absolute; inset:0 10vw; border-radius:50%; background:linear-gradient(170deg,#ffdd75,#ff6845 28%,#ed3475 55%,#a583ff 84%,#6b4bec); box-shadow:0 0 1vw #211b313d }
footer { margin-top:9vw; gap:2.2vw; justify-content:start }
strong { background:#fff1dc; color:#211b31; border-radius:6vw; padding:1.25vw 2.4vw }
`,
  `
<header><span>Forma® &nbsp; Festival</span><span>Lineup &nbsp; &nbsp; Programme &nbsp; &nbsp; Visit</span></header>
<figure>${Array.from({ length: 15 }, (_, i) => `<i style="transform:rotate(${i * 12}deg)"></i>`).join('')}</figure>
<h1>Forma</h1>
<p>Sound, image<br>and new media.</p>
<footer><strong>Get tickets &nbsp; →</strong><span>18–21 June &nbsp; / &nbsp; Lisboa</span></footer>`,
)

const fieldwork = documentHtml(
  `
body { background:#ffdfab; color:#153e37; text-align:center; padding:3vw 4vw }
header { font:bold 1.25vw monospace; letter-spacing:.16vw }
h1 { font:13vw/1 Georgia,serif; letter-spacing:-.85vw; margin-top:2vw }
p { font:italic 2.5vw Georgia,serif }
svg { position:absolute; bottom:0; left:0; width:100%; z-index:-1 }
footer { position:absolute; bottom:3vw; left:4vw; right:4vw; color:#fff5d5 }
`,
  `
<header><span>TRAVEL JOURNAL</span><span>VOL. 08</span></header>
<h1>Fieldwork</h1><p>A summer in the Julian Alps</p>
<svg viewBox="0 0 100 40" xmlns="http://www.w3.org/2000/svg">
  <circle cx="67" cy="15" r="8" fill="#fa6643"/>
  <path fill="#daa279" d="M0 21L21 8 24 11 28 9 44 17 51 13 55 15 71 21 82 11 87 13 100 4V40H0Z"/>
  <path fill="#60978b" d="M0 20L19 12 26 15 30 14 53 24 65 21 70 17 74 18 95 8 100 9V40H0Z"/>
  <path fill="#22615b" d="M0 8L10 15 17 16 22 20 33 21 51 28 75 20 85 21 100 11V40H0Z"/>
  <path fill="#f3bd83" d="M23 26H84L58 34H33Z"/>
  <path fill="#103f38" d="M0 15Q22 25 52 28Q29 28 26 30L80 31L100 26V40H0Z"/>
  <path fill="#0c302d" d="M100 17Q87 24 60 29L74 30Q53 30 26 40H100Z"/>
  <path fill="#fff5d5" d="M55 25V29H53Z"/>
</svg>
<footer><span>46°21′ N &nbsp; 14°05′ E</span><span>Read the story &nbsp; →</span></footer>`,
)

const pulse = documentHtml(
  `
body { background:#e4e6fc; color:#252546; padding:4vw }
main { background:#fff; border-radius:2.3vw; box-shadow:0 1.2vw 3vw #4f47ad24; padding:3vw 4vw }
header { padding-bottom:2vw; border-bottom:.1vw solid #e8e8f4; color:#666481 }
b { color:#4538ec; font-size:2.4vw; letter-spacing:-.1vw }
aside { background:#efedff; color:#4538ec; padding:.7vw 1.4vw; border-radius:3vw }
section { margin-top:3vw; display:flex; align-items:end; justify-content:space-between }
h1 { font-size:5.8vw; font-weight:500; line-height:1.15; letter-spacing:-.3vw }
small { color:#147357; background:#e2f9eb; padding:.5vw 1vw; border-radius:1vw; font-size:1.4vw; vertical-align:middle; letter-spacing:0 }
svg { display:block; margin:2vw 0 1vw; width:100% }
footer { color:#666481; font-size:1.4vw }
`,
  `
<main>
<header><b>Pulse</b><span>Overview &nbsp; &nbsp; Audience &nbsp; &nbsp; Reports</span><aside>Studio A</aside></header>
<section><div>Monthly listeners<h1>48,520 <small>+ 18.4%</small></h1></div><div>Last 7 days</div></section>
<svg viewBox="0 0 84 22" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#958aff"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>
  <path d="M0 5H84M0 11H84M0 17H84" stroke="#e6e5f4" stroke-width=".15"/>
  <path d="M0 17C9 17 10 10 16 11S28 19 36 13S43 5 51 8S61 14 67 6S79 6 84 1V22H0" fill="url(#wash)"/>
  <path d="M0 17C9 17 10 10 16 11S28 19 36 13S43 5 51 8S61 14 67 6S79 6 84 1" stroke="#5742fa" stroke-width=".55" fill="none"/>
  <circle cx="67" cy="6" r="1.1" fill="#5742fa" stroke="#fff" stroke-width=".45"/>
</svg>
<footer><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></footer>
</main>`,
)

export const starterDesigns = [
  { title: 'Forma', label: 'home.eventSite', html: forma },
  { title: 'Pulse', label: 'home.analytics', html: pulse },
  { title: 'Fieldwork', label: 'home.journal', html: fieldwork },
] as const

export type StarterDesign = (typeof starterDesigns)[number]
