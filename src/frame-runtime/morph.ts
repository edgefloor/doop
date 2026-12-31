import { TONDO_ATTR } from '../../shared/tondoAttrs'
import { prepareImages } from './imageQueue'
import { markDesignHeadNode, isScriptMadeStyle } from './designHead'
import { syncCropVisibility } from './cropVisibility'
import { syncPathVisibility } from './paths'
import { replayScript } from './replay'
import { vSheet } from './sheets'
import { clearReview } from './repeatStyle'
import { rebaseStyleEdits } from './styles'

/* The parent posts HTML in and the runtime morphs the live DOM to match:
   only changed elements are touched, so updates render in place with no
   white reload flash. */

function syncAttrs(from: Element, to: Element, queued = false): void {
  for (let i = from.attributes.length - 1; i >= 0; i--) {
    const name = from.attributes[i]!.name
    if (name === 'data-v-ran') continue
    // The image queue reconciles sources after the morph. Keep loaded pixels
    // when an unrelated stream update changes only the text around them.
    if (
      queued &&
      ((from.nodeName === 'IMG' && (name === 'src' || name === 'srcset')) ||
        (from.nodeName === 'SOURCE' && from.parentElement?.nodeName === 'PICTURE' && name === 'srcset'))
    )
      continue
    if (!to.hasAttribute(name)) from.removeAttribute(name)
  }
  for (const a of to.attributes) {
    if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value)
  }
}

function isOpaque(el: Element): boolean {
  // subtrees we swap wholesale instead of walking
  const n = el.nodeName
  return n === 'STYLE' || n === 'TEXTAREA' || n === 'IFRAME' || el.namespaceURI !== 'http://www.w3.org/1999/xhtml'
}

// Inserting or removing a sibling must not reload the images, scripts and
// nested documents after it. Look for the next unchanged node. Executed
// scripts carry a runtime marker, so compare their source separately.
function sameSibling(a: Node, b: Node) {
  if (a.isEqualNode(b)) return true
  if (!(a instanceof Element && b instanceof Element) || a.localName !== b.localName) return false
  if (a.id && a.id === b.id) return true
  const id = a.getAttribute(TONDO_ATTR.id)
  if (id && id === b.getAttribute(TONDO_ATTR.id)) return true
  return a.localName === 'script' && a.getAttribute('src') === b.getAttribute('src') && a.textContent === b.textContent
}

// Match in document order without moving live nodes. A hole in the result
// means an insertion. Bound the total lookahead for a complete rewrite.
function alignChildren(own: ChildNode[], next: NodeListOf<ChildNode>) {
  if (!own.length) return own
  const matched: ChildNode[] = []
  let index = 0
  let budget = own.length + next.length
  for (let i = 0; i < next.length && index < own.length; i++) {
    const current = own[index]!
    const target = next[i]!
    const shifted = own.length - index !== next.length - i || current.nodeName !== target.nodeName
    if (shifted && !sameSibling(current, target)) {
      for (let step = 1; budget > 0 && (index + step < own.length || i + step < next.length); step++, budget--) {
        if (next[i + step] && sameSibling(current, next[i + step]!)) {
          i += step
          break
        }
        if (own[index + step] && sameSibling(own[index + step]!, target)) {
          for (const end = index + step; index < end; index++) own[index]!.remove()
          break
        }
      }
    }
    matched[i] = own[index++]!
  }
  for (; index < own.length; index++) own[index]!.remove()
  return matched
}

function morphChildren(from: Node, to: Node, queued: boolean): void {
  const head = from === document.head
  /* a script-made style the new HTML also holds (a copy saved before saves
     left them out, or pasted in) is the design's from now on, so the morph
     matches it rather than adding a second copy in front of it */
  if (head) {
    for (const node of from.childNodes) {
      if (isScriptMadeStyle(node) && [...to.childNodes].some((t) => t.isEqualNode(node))) markDesignHeadNode(node)
    }
  }
  /* the children the morph matches against: in the head, the script-made
     styles stand aside and stay where they are */
  const own = head ? [...from.childNodes].filter((n) => !isScriptMadeStyle(n)) : [...from.childNodes]
  const tc = to.childNodes
  const matched = alignChildren(own, tc)
  let last: Node | null = null
  for (let i = 0; i < tc.length; i++) {
    const t = tc[i]!
    let f: Node | undefined = matched[i]
    if (!f) {
      f = document.importNode(t, true)
      /* after the last matched node: ahead of the script-made styles, so the
         cascade keeps the order the scripts wrote them in */
      from.insertBefore(f, last ? last.nextSibling : from.firstChild)
    } else if (f.nodeType !== t.nodeType || (f.nodeType === 1 && f.nodeName !== t.nodeName)) {
      const fresh = document.importNode(t, true)
      from.replaceChild(fresh, f)
      f = fresh
    } else if (t.nodeType === 3 || t.nodeType === 8) {
      if (f.nodeValue !== t.nodeValue) f.nodeValue = t.nodeValue
    } else if (t.nodeType === 1) {
      const fe = f as Element
      const te = t as Element
      syncAttrs(fe, te, queued)
      if (fe.nodeName === 'SCRIPT') {
        if (fe.textContent !== te.textContent) {
          fe.textContent = te.textContent
          fe.removeAttribute('data-v-ran') // changed script: re-execute
        }
      } else if (isOpaque(fe)) {
        if (fe.innerHTML !== te.innerHTML) fe.innerHTML = te.innerHTML
      } else {
        morphChildren(fe, te, queued)
      }
    }
    if (head) markDesignHeadNode(f)
    last = f
  }
}

/* A classic head script normally runs before the parser reaches the body.
   Here the body is already laid out. Keep that layout available to scripts
   but don't paint it unstyled while they load. Never hide a painted design
   again on edits, or wait indefinitely for an unreachable host. */
let painted = false
const pending = new Set<HTMLScriptElement>()
let deadline: number | undefined

export function paintBlocked() {
  return !painted && deadline !== undefined
}

function reveal(): void {
  if (painted) return
  painted = true
  pending.clear()
  if (deadline !== undefined) {
    clearTimeout(deadline)
    vSheet?.deleteRule(0)
  }
}

function scriptDone(this: HTMLScriptElement): void {
  if (!pending.delete(this) || pending.size) return
  // Let load handlers and their mutation observers finish generating CSS.
  requestAnimationFrame(() => {
    if (!pending.size) reveal()
  })
}

function firstPaint(): void {
  if (painted || !vSheet) return
  for (const script of pending) {
    if (!script.isConnected) pending.delete(script)
  }
  if (!pending.size) {
    if (document.body.firstElementChild || deadline !== undefined) reveal()
    return
  }
  if (deadline !== undefined) return
  vSheet.insertRule('html:root{opacity:0!important;transition:none!important}', 0)
  deadline = window.setTimeout(reveal, 5000)
}

/* cloned/imported script nodes never execute — swap in fresh ones */
function activateScripts(): void {
  for (const old of document.querySelectorAll('script:not([data-v-ran]):not([data-v-boot])')) {
    if (old === replayScript) continue
    const s = document.createElement('script')
    for (const attr of old.attributes) s.setAttribute(attr.name, attr.value)
    s.textContent = old.textContent
    s.setAttribute('data-v-ran', '1')
    /* An external script can start observing after the whole design is in
       place. Give document observers a child-list change on first load so
       they can generate styles without waiting for the next edit. */
    if (s.src) {
      if (
        !painted &&
        document.head.contains(old) &&
        !s.hasAttribute('async') &&
        !s.defer &&
        !s.noModule &&
        (!s.type || /^(text|application)\/(java|ecma)script$/i.test(s.type))
      ) {
        pending.add(s)
        s.addEventListener('load', scriptDone, { once: true })
        s.addEventListener('error', scriptDone, { once: true })
      }
      s.addEventListener(
        'load',
        () => {
          if (s.isConnected) document.head.appendChild(document.createComment('')).remove()
        },
        { once: true },
      )
    }
    old.parentNode!.replaceChild(s, old)
  }
  firstPaint()
}

// A classic script's global lexical bindings and event listeners survive
// DOM replacement. Compare the authored scripts before touching the live
// document. CSS, markup and inert data changes can still morph in place.
let scripts: string[] = []
export function render(html: string, bounded = false, restartOnScriptChange = false) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (restartOnScriptChange) {
    const next = Array.from(doc.scripts)
      .filter((s) => !s.type || /^(module|(text|application)\/(java|ecma)script)$/i.test(s.type.trim()))
      .map((s) => s.outerHTML)
    if (scripts.length && (scripts.length !== next.length || scripts.some((script, i) => script !== next[i])))
      return 'restart'
    scripts = next
  }
  // Toggling a universal transition rule on every post invalidates even
  // untouched SVG filters in WebKit. Settle only transitions created by this
  // edit, before the editor measures it. Keep authored animations running.
  const running = new Set(document.getAnimations())
  clearReview()
  morph(doc, bounded)
  for (const animation of document.getAnimations()) {
    if (animation instanceof CSSTransition && !running.has(animation) && animation.playbackRate !== 0)
      animation.finish()
  }
}

function morph(doc: Document, bounded: boolean): void {
  let loadImages: (() => void) | undefined
  try {
    loadImages = prepareImages(doc, bounded)
    syncAttrs(document.documentElement, doc.documentElement)
    /* the body's own attributes carry whole design systems (<body class="glaze">
       with every rule scoped under .glaze) — morphing only its children left
       those designs unstyled on the canvas */
    syncAttrs(document.body, doc.body)
    morphChildren(document.head, doc.head, bounded)
    morphChildren(document.body, doc.body, bounded)
    loadImages?.()
    activateScripts()
    syncPathVisibility()
    syncCropVisibility(true)
  } catch {
    document.documentElement.innerHTML = doc.documentElement.innerHTML
    loadImages?.()
    for (const node of document.head.childNodes) markDesignHeadNode(node)
  }
  rebaseStyleEdits()
}
