import { designRect, setBleed, viewX } from './bleed'
import {
  adoptRuntimePort,
  apply,
  editorWindow,
  hasOwn,
  isTrusted,
  postToEditor,
  readMessageData,
  readMessageSource,
  runtimePort,
  sendToEditor,
} from './channel'
import { sheetOutranksInline } from './inlineStyle'
import { isLocked, styleTarget } from './dom'
import { layerPlacement, moveTarget, placementOrigin } from './drop'
import { activeEl, editing } from './textSelection'
import {
  activate,
  deactivate,
  editableText,
  editsSent,
  endEditFromFrame,
  placeCaret,
  selectAllIn,
  setEdit,
} from './edit'
import { elementGeometry, ownRotation, renderedBox, sizable } from './geometry'
import { setHeld } from './hold'
import {
  contextHit,
  describe,
  drawingHit,
  hitInfo,
  hoverProbe,
  textHoverProbe,
  linkHrefAt,
  measure,
  moveHit,
  probe,
  probeTarget,
} from './hit'
import { setCropEditing } from './cropVisibility'
import { imageCropTarget, replaceImage } from './images'
import { recordSheetError, waitForPreview } from './previewReady'
import { handoff } from './handoff'
import { inspect, rootFill } from './inspect'
import { repeatStyle } from './repeatStyle'
import { render } from './morph'
import { editGeometry } from './move'
import { pathInfo, setMovingDrawing, setPathEditing } from './paths'
import { protoHtmlChanged, type ProtoMessageType } from './proto'
import type { EditorMessage, EditorMessageOf, FrameRequests, FrameRequestType, ReqId } from './protocol'
import { exportSnapshot } from './serialize'
import { setCanvasCursor, setOutlines, withoutOutlines } from './sheets'
import {
  applyStyle,
  beginPanelEdit,
  beginStyleEdit,
  endStyleEdit,
  flushStyleSave,
  nudgeLayers,
  panelEditFor,
  partPreview,
  styleSavePending,
} from './styles'
import { firstTextRun, formatLayers, formatText, runDecoration } from './text'
import type { Rect } from './types'
import { TONDO_ATTR } from '../../shared/tondoAttrs'

/** the document's look changed outside a render: the editor refreshes what it measured */
function notifyFrameUpdated(): void {
  postToEditor({ type: 'tondo:frame-updated' })
}

export function installFrameUpdates(): void {
  document.fonts.addEventListener('loadingdone', notifyFrameUpdated)
  document.addEventListener('error', recordSheetError, true)
  /* A linked sheet can declare unused faces without loading any font files.
     Capture its non-bubbling load event, including links added by later renders. */
  document.addEventListener(
    'load',
    (ev) => {
      const el = ev.target as Element | null
      if (
        el &&
        (el.tagName === 'IMG' || (el.tagName === 'LINK' && (el as HTMLLinkElement).relList.contains('stylesheet')))
      )
        notifyFrameUpdated()
    },
    true,
  )
}

/* a computed style per property, a text run's own where asked: what
   ⌥⌘C copies */
function computedValues(selector: unknown, properties: unknown[], fromTextRun: boolean): Record<string, string> | null {
  const computedEl = styleTarget(selector)
  if (!computedEl) return null
  const run = fromTextRun ? firstTextRun(computedEl) : computedEl
  const cs = getComputedStyle(run)
  const values: Record<string, string> = {}
  properties.forEach((name) => {
    values[name as string] =
      name === 'text-decoration-line' && run !== computedEl
        ? runDecoration(run, computedEl)
        : cs.getPropertyValue(name as string)
  })
  return values
}

/* every picked layer that can move moves by the same delta, a picked
   parent carrying its picked descendants */
function nudge(selectors: unknown[], dx: number | undefined, dy: number | undefined): boolean {
  const movable = selectors
    .map((selector) => {
      try {
        return { selector, el: document.querySelector(selector as string) }
      } catch {
        return { selector, el: null }
      }
    })
    .filter((p): p is { selector: unknown; el: Element } => !!p.el && elementGeometry(p.el).enabled)
  const moved = movable
    .filter((p) => !movable.some((other) => other.el !== p.el && other.el.contains(p.el)))
    .map((p) => editGeometry(p.selector, { kind: 'nudge', dx, dy }))
  return moved.indexOf(true) !== -1
}

/* a ⌘-clicked #link: to the element it names, or the top for a bare # */
function scrollToAnchor(id: string): void {
  let anchorId = id
  try {
    anchorId = decodeURIComponent(id)
  } catch {
    /* keep it as written */
  }
  /* as a browser does: an element named so wins, even one named top */
  const anchorEl = anchorId ? document.getElementById(anchorId) || document.getElementsByName(anchorId)[0] : null
  if (anchorEl) anchorEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
  else if (!anchorId || anchorId === 'top') window.scrollTo({ top: 0, behavior: 'smooth' })
}

/* the Layers panel's rename lands on the live element too */
function rename(selector: unknown, name: unknown, elementId: unknown): boolean {
  const namedEl = styleTarget(selector)
  if (namedEl) {
    if (typeof name === 'string') namedEl.setAttribute(TONDO_ATTR.name, name)
    else if (name === null) namedEl.removeAttribute(TONDO_ATTR.name)
    /* the saved document stamps the element's id with its name; the live
       one follows, and a rolled-back stamp (null) comes off again */
    if (typeof elementId === 'string' && !namedEl.hasAttribute(TONDO_ATTR.id))
      namedEl.setAttribute(TONDO_ATTR.id, elementId)
    else if (elementId === null) namedEl.removeAttribute(TONDO_ATTR.id)
  }
  return !!namedEl
}

// Mirror the Layers eye in the live document, including during text edits.
function setVisibility(selector: unknown, hidden: unknown): boolean {
  const hideEl = styleTarget(selector)
  if (hideEl && hideEl.hasAttribute(TONDO_ATTR.hidden) !== !!hidden) {
    const hideStyle = hideEl.style
    if (hidden) {
      if (hideStyle.display) {
        const priority = hideStyle.getPropertyPriority('display')
        hideEl.setAttribute(TONDO_ATTR.display, hideStyle.display + (priority ? ' !' + priority : ''))
      }
      hideEl.setAttribute(TONDO_ATTR.hidden, 'true')
      hideStyle.setProperty('display', 'none', 'important')
      if (activeEl && hideEl.contains(activeEl)) deactivate()
    } else {
      const prior = hideEl.getAttribute(TONDO_ATTR.display)
      hideEl.removeAttribute(TONDO_ATTR.hidden)
      hideEl.removeAttribute(TONDO_ATTR.display)
      if (prior) {
        const parts = prior.split(' !')
        hideStyle.setProperty('display', parts[0]!, parts[1] || '')
      } else hideStyle.removeProperty('display')
      if (!hideEl.getAttribute('style')) hideEl.removeAttribute('style')
    }
  }
  return !!hideEl
}

/* a lock set from the Layers panel lands on the live element too: while
   editing, the parent withholds html, and the next text save serializes
   this document — the attribute has to be here or the save drops it. A
   lock over the element being typed in ends that edit. */
function setLock(selector: unknown, locked: unknown): boolean {
  const lockEl = styleTarget(selector)
  if (lockEl) {
    if (locked) {
      lockEl.setAttribute(TONDO_ATTR.locked, 'true')
      if (activeEl && lockEl.contains(activeEl)) deactivate()
    } else lockEl.removeAttribute(TONDO_ATTR.locked)
  }
  return !!lockEl
}

/* where a stored selector is now: comment pins, the outlines of a pick */
function locate(d: EditorMessageOf<'tondo:locate'>): void {
  let found: Rect | null = null
  /* undefined, not null, until the selector resolves: the reply's box keeps its old value */
  let target: Element | null | undefined
  try {
    target = d.selector ? document.querySelector(d.selector) : null
    if (target) found = designRect(target)
  } catch {
    /* bad selector -> null */
  }
  const canSize = !!target && sizable(target)
  answer('tondo:locate-result', d.reqId, {
    selector: d.selector,
    rect: found,
    sizable: canSize,
    rotation: canSize ? ownRotation(target!) || 0 : 0,
    box: target && found ? renderedBox(target, found) : null,
  })
}

/** Answer the request named `K` with its reply's fields (protocol.ts). */
function answer<K extends FrameRequestType>(
  type: `${K}-result`,
  reqId: ReqId | undefined,
  fields: FrameRequests[K]['reply'],
): void {
  /* TypeScript cannot follow one `K` through the spread */
  postToEditor({ type, reqId, ...fields } as EditorReply)
}
type EditorReply = Parameters<typeof postToEditor>[0]

// Only a transition from a preview needs this wait. Leave the HTML
// acknowledgement, hit testing and the image queue independent of it.
let renderedId: ReqId | undefined
let stopPreview: (() => void) | undefined
function previewReady({ reqId, documentId, checkMotion }: EditorMessageOf<'tondo:preview-ready'>) {
  if (documentId === undefined || documentId !== renderedId) return
  stopPreview?.()
  stopPreview = waitForPreview((status) => {
    stopPreview = undefined
    const motion =
      checkMotion &&
      status === 'ready' &&
      (document.getAnimations().some((a) => a.playState === 'running' && !(a instanceof CSSTransition)) ||
        !!document.querySelector('svg animate, svg animateTransform, svg animateMotion') ||
        [...document.querySelectorAll('video')].some((video) => !video.paused))
    const viewport = motion ? { width: innerWidth, height: innerHeight, density: devicePixelRatio } : undefined
    answer('tondo:preview-ready-result', reqId, { documentId, status, motion, viewport })
  })
}

/* A frame-updated message only means the DOM changed. Wait for two
   animation callbacks with recent timestamps, ignoring older ticks queued
   while the overview was rendering. This estimates readiness, not paint
   completion. A newer request supersedes any outstanding sample. */
let zoomSample = 0
function zoomReady({ since, timeout, reqId }: EditorMessageOf<'tondo:zoom-ready'>) {
  cancelAnimationFrame(zoomSample)
  let fresh = 0
  function sample(time: number) {
    const now = performance.now()
    if (performance.timeOrigin + now - since >= timeout) return
    fresh = time + performance.timeOrigin >= since && now - time < 45 ? fresh + 1 : 0
    if (fresh < 2) zoomSample = requestAnimationFrame(sample)
    else answer('tondo:zoom-ready-result', reqId, {})
  }
  zoomSample = requestAnimationFrame(sample)
}

/* The prototype's own messages are proto.ts's to hear, session replay's
   replay.ts's; everything else the editor sends is handled here. */
type CommandType = Exclude<EditorMessage['type'], ProtoMessageType | 'tondo:replay'>

/* One handler per message the editor sends (protocol.ts): a message added
   there without a handler here is a type error. The fields are the editor's
   (frameBridge posts them typed); the checks some handlers make on them are
   the ones they always made. */
const handlers: { [T in CommandType]: (d: EditorMessageOf<T>, ev: MessageEvent) => void } = {
  'tondo:runtime-port': (_d, ev) => {
    if (!runtimePort && ev.ports && ev.ports[0]) adoptRuntimePort(ev.ports[0])
  },
  'tondo:repeat-style': (d) => answer('tondo:repeat-style-result', d.reqId, repeatStyle(d)),
  'tondo:inspect': (d) => answer('tondo:inspect-result', d.reqId, { info: inspect(d.selector) }),
  'tondo:handoff': (d) => answer('tondo:handoff-result', d.reqId, { info: handoff(d.selector) }),
  /* one Design panel edit across every layer picked in this frame: begun,
     previewed and committed as one undo step, then read back per layer */
  'tondo:design-selection': (d) => {
    const selectors = d.targets.map((target) => target.selector)
    if (d.phase === 'begin' || d.phase === 'apply') beginPanelEdit(selectors)
    const edit = panelEditFor(selectors)
    if (edit && (d.phase === 'apply' || d.phase === 'preview')) {
      for (const { selector, styles, geometry } of d.targets) {
        if (styles) applyStyle(selector, styles)
        if (geometry) editGeometry(selector, geometry)
      }
    }
    if (edit && (d.phase === 'apply' || d.phase === 'commit' || d.phase === 'cancel'))
      endStyleEdit(edit.selector, d.phase === 'cancel')
    if (d.phase === 'begin' || d.phase === 'preview') return answer('tondo:design-selection-result', d.reqId, {})
    const layers = selectors.flatMap((selector) => {
      const info = !isLocked(styleTarget(selector)) && inspect(selector, selectors.length === 1)
      return info ? [{ selector, info }] : []
    })
    answer('tondo:design-selection-result', d.reqId, { layers })
  },
  'tondo:root-fill': (d) => answer('tondo:root-fill-result', d.reqId, { fill: rootFill() }),
  'tondo:outlines': (d) => setOutlines(d.on === true),
  'tondo:hold': (d) => setHeld(d.on === true),
  'tondo:bleed': (d) => {
    if (typeof d.px === 'number') setBleed(d.px)
  },
  'tondo:computed': (d) => {
    if (!Array.isArray(d.properties)) return
    answer('tondo:computed-result', d.reqId, {
      values: withoutOutlines(() => computedValues(d.selector, d.properties, d.fromTextRun === true)),
    })
  },
  'tondo:settle': (d) => {
    flushStyleSave()
    // Undo must receive all pending saves before this acknowledgement.
    if (runtimePort) sendToEditor({ event: 'settled', reqId: d.reqId })
  },
  'tondo:part-preview': (d) => {
    const selectors = d.targets.map(({ selector }) => selector)
    if (d.phase === 'begin' || d.phase === 'apply') {
      if (!selectors.length || selectors.some((s) => !styleTarget(s) || isLocked(styleTarget(s))))
        return answer('tondo:part-preview-result', d.reqId, {})
      beginPanelEdit(selectors, true)
    }
    const edits = partPreview(selectors)
    if (!edits) return answer('tondo:part-preview-result', d.reqId, {})
    let valid = true
    if (d.phase === 'apply' || d.phase === 'preview') {
      for (const { selector, styles, geometry } of d.targets) {
        if (styles && !applyStyle(selector, styles)) valid = false
        if (geometry && !editGeometry(selector, geometry)) valid = false
      }
    }
    const patches = valid
      ? edits.map((edit) =>
          Object.fromEntries(
            Object.entries({ ...edit.styles, ...edit.paint }).flatMap(([name, value]) =>
              value === undefined ? [] : [[name, value === null ? null : String(value)] as const],
            ),
          ),
        )
      : undefined
    if (!valid || d.phase === 'commit' || d.phase === 'cancel' || d.phase === 'apply')
      endStyleEdit(selectors.at(-1), true)
    answer('tondo:part-preview-result', d.reqId, { patches, info: inspect(selectors.at(-1)) })
  },
  'tondo:style-priority': (d) => {
    const el = styleTarget(d.selector)
    const owner = el?.closest('[' + TONDO_ATTR.instance + ']')
    const important =
      el &&
      !isLocked(el) &&
      (el === owner || el.getAttribute(TONDO_ATTR.part) === d.part) &&
      owner?.getAttribute(TONDO_ATTR.id) === d.instanceId
        ? sheetOutranksInline(el, d.name, d.value)
        : null
    answer('tondo:style-priority-result', d.reqId, { important })
  },
  'tondo:style': (d) => {
    if (!d.styles || typeof d.styles !== 'object') return
    const applied = applyStyle(d.selector, d.styles, d.uniformText === true)
    answer('tondo:style-result', d.reqId, { ok: applied, info: applied ? inspect(d.selector) : null })
  },
  'tondo:replace-image': (d) => {
    const replaced = replaceImage(d.selector, d.image, d.url)
    answer('tondo:replace-image-result', d.reqId, { ok: replaced, info: replaced ? inspect(d.selector) : null })
  },
  'tondo:nudge': (d) => {
    if (!Array.isArray(d.selectors)) return
    const ok = nudgeLayers(d.selectors, () => nudge(d.selectors, d.dx, d.dy))
    if (ok) notifyFrameUpdated()
    answer('tondo:nudge-result', d.reqId, { ok })
  },
  'tondo:geometry': (d) => {
    const changed = editGeometry(d.selector, d.edit)
    answer('tondo:geometry-result', d.reqId, { ok: changed, info: changed ? inspect(d.selector) : null })
  },
  'tondo:style-gesture': (d) => {
    const changed =
      d.phase === 'begin'
        ? beginStyleEdit(d.selector, d.followers)
        : d.phase === 'commit' || d.phase === 'cancel'
          ? endStyleEdit(d.selector, d.phase === 'cancel')
          : false
    answer('tondo:style-gesture-result', d.reqId, { info: changed ? inspect(d.selector) : null })
  },
  'tondo:html': (d) => {
    if (typeof d.html !== 'string' || editing) return
    /* A document built from one of our own edits (a hosted font's link
       added to it on save) left before any edit made since: one whose save
       is still waiting, or one already sent. Rendering it would put those
       edits back as they were, and the waiting save would then send the
       older document. It is dropped; the newer edit's save comes back the
       same way, built from that one. */
    if (typeof d.basis === 'number' && (d.basis !== editsSent || styleSavePending())) {
      if (d.reqId) answer('tondo:html-result', d.reqId, { outdated: true })
      return
    }
    stopPreview?.()
    stopPreview = undefined
    renderedId = d.reqId
    if (render(d.html, d.boundedImages === true, d.restartOnScriptChange === true) === 'restart') {
      if (d.reqId) answer('tondo:html-result', d.reqId, { restart: true })
      return
    }
    notifyFrameUpdated()
    protoHtmlChanged()
    if (d.reqId) answer('tondo:html-result', d.reqId, {})
  },
  'tondo:text-format': (d) => {
    if (Array.isArray(d.selectors))
      answer('tondo:text-format-result', d.reqId, { selectors: formatLayers(d.selectors, d.command) })
    else formatText(d.command)
  },
  'tondo:anchor': (d) => {
    if (typeof d.id === 'string') scrollToAnchor(d.id)
  },
  /* a wheel over a cover the editor lays on the frame (the prototype
     player's comment mode): the document scrolls as if it had the wheel */
  'tondo:scroll-by': (d) => {
    if (typeof d.dx !== 'number' || typeof d.dy !== 'number') return
    const scroller = document.scrollingElement || document.documentElement
    scroller.scrollBy(d.dx, d.dy)
    answer('tondo:scroll-by-result', d.reqId, {})
  },
  'tondo:cursor': (d) => setCanvasCursor(d.cursor),
  'tondo:edit': (d) => {
    if (!d.on || typeof d.x !== 'number' || typeof d.y !== 'number') return setEdit(!!d.on, d.protectInstances)
    const target = document.elementFromPoint(viewX(d.x), viewX(d.y))
    const dblEl = editableText(target, !!d.protectInstances)
    // Reject the initial hit before entering edit mode. Leaving an active
    // session otherwise serializes the frame even without a keystroke.
    if (dblEl === undefined) return endEditFromFrame()
    setEdit(true, d.protectInstances)
    if (dblEl) {
      activate(dblEl, d.x, d.y, true)
      /* the Text tool's click puts the caret where it landed; a double-click selects the whole text */
      if (d.caret) placeCaret(d.x, d.y)
      else selectAllIn(dblEl)
    }
  },
  'tondo:rename': (d) => answer('tondo:rename-result', d.reqId, { ok: rename(d.selector, d.name, d.elementId) }),
  'tondo:visibility': (d) => answer('tondo:visibility-result', d.reqId, { ok: setVisibility(d.selector, d.hidden) }),
  'tondo:lock': (d) => answer('tondo:lock-result', d.reqId, { ok: setLock(d.selector, d.locked) }),
  'tondo:probe': (d) =>
    answer('tondo:probe-result', d.reqId, { hit: probe(d.x, d.y, d.grouped === true, d.selected, d.handoff === true) }),
  'tondo:link-hit': (d) => answer('tondo:link-hit-result', d.reqId, { href: linkHrefAt(d.x, d.y) }),
  'tondo:enter-group': (d) => {
    /* a double-click: the layer one level into a picked group, or null
       when the point is on no picked group (the double-click edits instead) */
    const shallow = probeTarget(d.x, d.y, true, d.selected, false)
    const inner = probeTarget(d.x, d.y, true, d.selected, true)
    answer('tondo:enter-group-result', d.reqId, { hit: inner && inner !== shallow ? hitInfo(inner) : null })
  },
  'tondo:context-hit': (d) => answer('tondo:context-hit-result', d.reqId, { hit: contextHit(d.x, d.y, d.selected) }),
  'tondo:drawing-hit': (d) =>
    answer('tondo:drawing-hit-result', d.reqId, { hit: drawingHit(d.x, d.y, d.standalone, d.selected) }),
  'tondo:move-hit': (d) => answer('tondo:move-hit-result', d.reqId, { hit: moveHit(d.x, d.y, d.selected) }),
  // where the body's absolute layers are placed from, for new drawings
  'tondo:placement-origin': (d) =>
    answer('tondo:placement-origin-result', d.reqId, { origin: placementOrigin(document.body) }),
  'tondo:layer-placement': (d) =>
    answer('tondo:layer-placement-result', d.reqId, { styles: layerPlacement(d.selector, d.target) }),
  'tondo:move-target': (d) =>
    answer('tondo:move-target-result', d.reqId, { result: moveTarget(d.selector, d.x, d.y, d.at) }),
  'tondo:path': (d) => answer('tondo:path-result', d.reqId, { hit: pathInfo(d) }),
  'tondo:path-editing': (d) => {
    setPathEditing(d.selector || null)
    answer('tondo:path-editing-result', d.reqId, {})
  },
  'tondo:image-crop-target': (d) => answer('tondo:image-crop-target-result', d.reqId, { hit: imageCropTarget(d) }),
  'tondo:crop-editing': (d) => {
    setCropEditing(d.selector || null, d.kind)
    answer('tondo:crop-editing-result', d.reqId, {})
  },
  'tondo:drawing-moving': (d) => {
    setMovingDrawing(d.selector || null)
    answer('tondo:drawing-moving-result', d.reqId, {})
  },
  'tondo:hover': (d) =>
    answer('tondo:hover-result', d.reqId, {
      hit: d.text ? textHoverProbe(d.x, d.y) : hoverProbe(d.x, d.y, d.selected, d.handoff === true),
    }),
  'tondo:measure': (d) =>
    answer('tondo:measure-result', d.reqId, { measure: measure(d.selector, d.x, d.y, d.selected, d.handoff) }),
  'tondo:select': (d) => answer('tondo:select-result', d.reqId, { hit: describe(d.selector) }),
  'tondo:snapshot': (d) => {
    /* the document as it stands, script-made elements included, for an
       export of what the person sees */
    const reply = (html: string | null): void => answer('tondo:snapshot-result', d.reqId, { html })
    try {
      exportSnapshot().then(reply, () => {
        reply(null)
      })
    } catch {
      reply(null)
    }
  },
  'tondo:locate': locate,
  'tondo:preview-ready': previewReady,
  'tondo:zoom-ready': zoomReady,
}

function handle(d: EditorMessage, ev: MessageEvent): void {
  if (!hasOwn(handlers, d.type)) return
  /* the table pairs each type with its own message's handler, which one
     index into it cannot carry */
  const run = handlers[d.type as CommandType] as (d: EditorMessage, ev: MessageEvent) => void
  run(d, ev)
}

export function installCommands(): void {
  window.addEventListener(
    'message',
    (ev) => {
      /* only the parent drives this document — a script inside the frame must
         not be able to pose as the panel and push edits into the save path */
      if (!isTrusted(ev) || apply(readMessageSource, ev, []) !== editorWindow) return
      const data = apply(readMessageData, ev, []) as object | null
      if (!data || !hasOwn(data, 'type')) return
      /* A design can run during render. Keep the command independent of the
         live event. Only the editor posts here, and it posts EditorMessages. */
      handle({ ...data } as EditorMessage, ev)
    },
    true, // consume editor commands before any design listener can modify them
  )
}
