import { TONDO_ATTR } from '../../../shared/tondoAttrs'

export const pulse = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Pulse</title>
<style>
* { box-sizing:border-box; margin:0 }
body {
  background:#e8ebff; color:#15152a; padding:0 3.2vw; overflow:hidden;
  font:1.55vw/1.2 Arial,sans-serif; letter-spacing:-.03em
}

header,nav,.brand,.artist,.period,.summary,.change,.stats,article,.share { display:flex; align-items:center }
header { height:8.5vw; justify-content:space-between }
.brand { font-size:3.2vw; font-weight:bold; letter-spacing:-.074em; gap:.68vw }
.brand svg { width:3.4vw }
nav { gap:3vw; color:#595a71 }
nav b { border-radius:4vw; padding:.9vw 1.65vw; background:#15152a; color:white; font-weight:normal }
.artist { gap:.8vw; font-weight:bold }
.artist svg:first-child { width:3.4vw }
.arrow { width:1.25vw; fill:none; stroke:currentColor; stroke-width:2 }

main { background:#fff; border-radius:2.5vw; padding:2.45vw 3.3vw 2.3vw }
.summary { justify-content:space-between; align-items:start }
.summary p { font-size:1.9vw; letter-spacing:-.04em }
.stats { gap:1.5vw }
h1 { font:inherit }
h2 { font-size:6.7vw; line-height:1.05; letter-spacing:-.038em; margin-left:-.34vw }
.change {
  font-size:1.6vw; font-weight:bold; color:#007046; background:#d4f8e6;
  border-radius:4vw; padding:.5vw 1vw; gap:.35vw
}
.change svg { width:1.45vw }
.stats small { color:#64667d; font-size:1.4vw; margin-left:-.6vw }
.period { background:#f2f3fa; border-radius:4vw; gap:1vw; padding:1.1vw 1.5vw }
.period svg:first-child { width:1.76vw }

figure { margin:1.5vw 0 1vw 3.8vw; position:relative }
.axis {
  position:absolute; right:101.5%; top:-.8vw; bottom:-.8vw;
  display:flex; flex-direction:column; justify-content:space-between; text-align:right
}
.axis,.dates { font-size:1.34vw; color:#64667d }
.chart { display:block; width:100% }
.dates { display:flex; justify-content:space-between; margin:0 -2.65vw 0 1.15vw; text-align:center }
.dates span { width:5.3vw }
.tooltip {
  position:absolute; left:78.57%; top:.85vw; transform:translateX(-50%);
  color:#fff; background:#15152a; padding:.8vw 1.15vw; border-radius:1vw; font-weight:bold; font-size:1.42vw
}

footer { display:grid; grid-template-columns:repeat(3,1fr); gap:1.5vw; margin-top:1.5vw }
article { background:white; padding:1.6vw; border-radius:2vw; gap:1.4vw }
article svg { flex:none; width:6.7vw; border-radius:.9vw }
.song { margin-bottom:.35vw; font-size:1.65vw }
.share { flex:none; font-weight:bold; font-size:1.4vw; gap:.5vw; margin-left:auto; align-self:start; margin-top:.8vw }
i { width:1.15vw; height:1.15vw; border-radius:50% }
strong { font-size:2.8vw; letter-spacing:-.04em }
</style>
</head>
<body>
<header ${TONDO_ATTR.name}="Navigation">
  <div ${TONDO_ATTR.name}="Wordmark" class="brand">
    <svg viewBox="0 0 42 36" fill="none" stroke="#4031fd" stroke-width="6" stroke-linecap="round">
      <path d="M4 17v6m8-13v19m8-25v28m8-25v17m8-12v5" transform="translate(4) skewX(-11)"/>
    </svg>
    <h1>Pulse</h1>
  </div>
  <nav><b>Overview</b><span>Music</span><span>Audience</span></nav>
  <div ${TONDO_ATTR.name}="Artist" class="artist">
    <svg viewBox="0 0 40 40">
      <circle cx="20" cy="20" r="20" fill="#ffacce"/>
      <path fill="#421339" d="M20 13C27-4 44 13 27 20C44 27 27 44 20 27C13 44-4 27 13 20C-4 13 13-4 20 13"/>
      <circle cx="20" cy="20" r="4" fill="#ffacce"/>
    </svg>
    <span>Mira Vale</span>
    <svg class="arrow" viewBox="0 0 16 16"><path d="M2 5l6 6 6-6"/></svg>
  </div>
</header>
<main ${TONDO_ATTR.name}="Streams">
  <div class="summary">
    <div>
      <p>Total streams</p>
      <div class="stats">
        <h2>154,962</h2>
        <div class="change">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M2 14L14 2M3 2h11v11"/>
          </svg>
          <span>18.4%</span>
        </div>
        <small>vs Apr 16–30</small>
      </div>
    </div>
    <div class="period">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="3" y="5" width="18" height="16" rx="3"/>
        <path d="M3 10H21M8 2V7M16 2V7"/>
      </svg>
      <span>May 1–15, 2026</span>
      <svg class="arrow" viewBox="0 0 16 16"><path d="M2 5l6 6 6-6"/></svg>
    </div>
  </div>
  <figure ${TONDO_ATTR.name}="Daily chart">
    <!-- Stacked areas from y=250, with 70 units per day and 80 streams per vertical unit. -->
    <div class="axis"><span>20k</span><span>15k</span><span>10k</span><span>5k</span><span>0</span></div>
    <svg ${TONDO_ATTR.name}="Track mix" class="chart" viewBox="0 0 980 250" role="img" aria-label="Daily streams by track">
      <path d="M0 0H980M0 62.5H980M0 125H980M0 187.5H980" stroke="#dcdfe9" stroke-width="1.25" stroke-dasharray="5 6"/>
      <path fill="#ff6b39" d="M0 179.875C30 179.875 40 141.35 70 141.35S110 160.57 140 166.375
        S180 170.375 210 170.375S250 83.125 280 83.125S320 101.1 350 118
        S390 167.625 420 167.625S460 167.6 490 144.5S530 52.125 560 52.125
        S600 91.5 630 113.875S670 164 700 164S740 71.25 770 71.25
        S810 116.375 840 116.375S880 104.05 910 88S950 36.125 980 36.125V250H0Z"/>
      <path fill="#ffa8d6" d="M0 191.125C30 191.125 40 160.1 70 160.1S110 177.145 140 181.5
        S180 181.875 210 181.875S250 111.875 280 111.875S320 124.425 350 138
        S390 179.75 420 179.75S460 180.5 490 161.75S530 86 560 86
        S600 113.75 630 131.375S670 174.125 700 174.125S740 95 770 95
        S810 132.875 840 132.875S880 123.875 910 110.625S950 66.625 980 66.625V250H0Z"/>
      <path fill="#4031fd" d="M0 215.875C30 215.875 40 198.225 70 198.225S110 212.5 140 212.5
        S180 217 210 206.25S250 158.75 280 158.75S320 167.175 350 176.25
        S390 204.125 420 204.125S460 209.325 490 197.5S530 145 560 145
        S600 169.75 630 180S670 196.25 700 196.25S740 146.25 770 146.25
        S810 169.375 840 169.375S880 162.125 910 150.625S950 111.875 980 111.875V250H0Z"/>
      <path d="M770 46V71.25" stroke="#15152a" stroke-dasharray="4 4" stroke-width="2"/>
      <path d="M770 71.25V250" stroke="white" stroke-dasharray="4 4" stroke-width="2.5"/>
      <circle cx="770" cy="71.25" r="9" fill="#15152a" stroke="#fff" stroke-width="4"/>
    </svg>
    <div class="tooltip"><span>May 12 · </span><span>14,300</span></div>
  </figure>
  <div class="dates">
    <span>May 1</span><span>May 3</span><span>May 5</span><span>May 7</span>
    <span>May 9</span><span>May 11</span><span>May 13</span><span>May 15</span>
  </div>
</main>
<footer ${TONDO_ATTR.name}="Top tracks">
  <article ${TONDO_ATTR.name}="Soft Focus">
    <svg viewBox="0 0 80 80" fill="#f3ff87">
      <path fill="#2e25e8" d="M0 0H80V80H0z"/>
      <path d="M7 43Q34 42 35 13Q36 42 64 43Q36 44 35 73Q34 44 7 43M45 20Q59 19 60 5Q61 19 75 20Q61 21 60 35Q59 21 45 20"/>
    </svg>
    <div><p class="song">Soft Focus</p><strong>86,492</strong></div>
    <div class="share"><i style="background:#4031fd"></i><span>56%</span></div>
  </article>
  <article ${TONDO_ATTR.name}="After Hours">
    <svg viewBox="0 0 80 80">
      <path fill="#ffa8d6" d="M0 0H80V80H0z"/>
      <g fill="none" stroke="#af0d4c" stroke-width="4" transform="rotate(-30 40 40)">
        <ellipse cx="40" cy="25" rx="31" ry="15"/>
        <ellipse cx="40" cy="35" rx="31" ry="15"/>
        <ellipse cx="40" cy="45" rx="31" ry="15"/>
        <ellipse cx="40" cy="55" rx="31" ry="15"/>
      </g>
    </svg>
    <div><p class="song">After Hours</p><strong>45,300</strong></div>
    <div class="share"><i style="background:#ffa8d6"></i><span>29%</span></div>
  </article>
  <article ${TONDO_ATTR.name}="Daybreak">
    <svg viewBox="0 0 80 80">
      <path fill="#ffc198" d="M0 0H80V80H0z"/>
      <circle cx="40" cy="39" r="29" fill="#ff5022"/>
      <path d="M0 65L80 31V80H0" fill="#52162b"/>
      <path d="M0 72L80 44M0 77L80 54M0 81L80 64" fill="none" stroke="#ff9262" stroke-width="2"/>
    </svg>
    <div><p class="song">Daybreak</p><strong>23,170</strong></div>
    <div class="share"><i style="background:#ff6b39"></i><span>15%</span></div>
  </article>
</footer>
</body></html>`
