import { MAX_EXPORT_PIXELS, MAX_EXPORT_SIDE } from '../../shared/exportScale'
import { frameExportSize } from '../../shared/frameRotation'
import { isCanvasElementHtml } from '../../shared/canvasPreview'
import type { Frame } from '../../shared/types'
import { colorAlphaOf } from '../frame-runtime/cssValues'
import { splitCss } from './fillOpacity'
import { snapshotFrame } from './frameBridge'
import { composeFrame } from './frameCompose'
import { useStore } from './store'
import { loadFramePages } from './ws'

/**
 * Render a frame to an image in this browser: the document is inlined into
 * one self-contained SVG (every image, stylesheet and font as a data: URL,
 * since an SVG drawn as an image loads nothing from the network), drawn
 * onto a canvas and encoded. The engine that shows the frame paints the
 * export, so it is exactly what the person sees, with no server render.
 *
 * Anything that cannot be inlined (an image whose host sends no CORS
 * headers, a document the XML serializer cannot round-trip) rejects, and
 * the caller falls back to the server's renderer.
 */

type RasterType = 'png' | 'jpeg'

/** A box inside the frame, in frame pixels. */
export interface ClipRect {
  x: number
  y: number
  width: number
  height: number
}

export interface RasterOptions {
  /** output pixel density; 2 for a retina export */
  scale: number
  type: RasterType
  /** JPEG only, 0-1 */
  quality?: number
  /** the whole render, fetches included, gives up when this fires */
  signal?: AbortSignal
  /** the part of the frame to keep; the whole frame when unset. The
   *  document is still laid out and painted whole, so an element keeps
   *  every style its ancestors give it and whatever paints behind it. */
  clip?: ClipRect
}

const RESOURCE_FETCH_MS = 15_000

function isWebKit() {
  return navigator.vendor === 'Apple Computer, Inc.' || /iPhone|iPad|iPod/.test(navigator.userAgent)
}

function hasEmbeddedImage(markup: string) {
  return /<(?:img|image|picture|video)\b|data:image\//i.test(markup)
}

export async function rasterizeFrame(frame: Frame, opts: RasterOptions): Promise<Blob> {
  if (frame.rotation && !opts.clip) {
    // A long thin design can become a very large square. Let the server
    // lower density before allocating an oversized backing canvas.
    const size = frameExportSize(frame)
    if (
      Math.max(size.width, size.height) * opts.scale > MAX_EXPORT_SIDE ||
      size.width * size.height * opts.scale ** 2 > MAX_EXPORT_PIXELS
    )
      throw new Error('Rotated image exceeds the browser render budget')
  }
  const signal = opts.signal ?? AbortSignal.timeout(RESOURCE_FETCH_MS)
  const snapshot = await snapshotFrame(frame.id)
  /* an unmounted frame renders from its saved HTML; a mounted one whose
     pixels cannot all be read is for the server */
  if (snapshot && snapshot.html === null) throw new Error('the frame cannot be drawn here')
  const html = snapshot?.html ?? (await savedHtml(frame))
  // WebKit can fire both load and decode on the outer SVG before its
  // foreignObject paints nested images. The resulting PNG/JPEG is valid
  // but empty where the artwork belongs. Use the existing Chromium fallback
  // for those exports, including images supplied by canvas components.
  const webkit = isWebKit()
  if (webkit && hasEmbeddedImage(html)) throw new Error('WebKit needs the server to render images')
  // A layer clip is in the document's own coordinates. A whole-frame
  // export also includes the turn applied by the stage outside the iframe.
  const rotation = opts.clip ? undefined : frame.rotation
  const svg = await inlineDocument(html, { width: frame.width, height: frame.height, signal, raster: true })
  // Backgrounds and masks can arrive in an external stylesheet.
  if (webkit && hasEmbeddedImage(svg)) throw new Error('WebKit needs the server to render images')
  const transparent = opts.type === 'png' && isCanvasElementHtml(html)
  return drawSvg(svg, { width: frame.width, height: frame.height, rotation, ...opts, signal, transparent })
}

/** A small backing layer for the live document during a deep zoom out. Never
 * open a page, fall back to saved HTML or ask the server for a screenshot. */
export async function zoomPreview(frameId: string, width: number, height: number, signal: AbortSignal) {
  const snapshot = await snapshotFrame(frameId)
  if (!snapshot?.html || signal.aborted) return null
  // The same decode race would flash a partial backing layer behind the live iframe.
  if (isWebKit() && hasEmbeddedImage(snapshot.html)) return null
  const svg = await inlineDocument(snapshot.html, { width, height, signal, preview: true })
  if (isWebKit() && hasEmbeddedImage(svg)) return null
  signal.throwIfAborted()
  // The preview only needs to cover the overview. Bound its longest edge
  // even on a very tall document.
  const scale = Math.min(1, 768 / Math.max(width, height))
  return paintSvg(svg, { width, height, scale, signal })
}

/** The HTML of a frame that is not on screen: read with its page first when
 *  this browser has not loaded that page, so it never draws a blank or old copy. */
async function savedHtml(frame: Frame): Promise<string> {
  await loadFramePages([frame.id])
  /* the store's source, as a document of its own: the canvas's styles composed in */
  return composeFrame(useStore.getState().canvas?.frames.find((f) => f.id === frame.id)?.html ?? frame.html)
}

/** The frame as an SVG file: the same self-contained document the raster
 *  draws (an HTML page inside a `foreignObject`, every resource inlined), so
 *  it opens anywhere a browser renders SVG but is not editable vector art.
 *  `clip` crops it by its viewBox; the white ground matches the PNG. */
export async function frameSvg(frame: Frame, opts: { clip?: ClipRect; signal?: AbortSignal } = {}): Promise<Blob> {
  const signal = opts.signal ?? AbortSignal.timeout(RESOURCE_FETCH_MS)
  const snapshot = await snapshotFrame(frame.id)
  if (snapshot && snapshot.html === null) throw new Error('the frame cannot be drawn here')
  const svg = await inlineDocument(snapshot?.html ?? (await savedHtml(frame)), {
    width: frame.width,
    height: frame.height,
    signal,
    clip: opts.clip,
    rotation: opts.clip ? undefined : frame.rotation,
    background: '#fff',
    standalone: true,
  })
  return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
}

/** The part of the frame a rendered box covers, in whole frame pixels
 *  (rounded outward, so an edge at a fraction is kept), or null when the
 *  box lies outside the frame: what the frame clips away is not in any
 *  render of it. */
export function clipToFrame(
  rect: { x: number; y: number; width: number; height: number },
  frame: { width: number; height: number },
): ClipRect | null {
  const left = Math.max(0, Math.floor(rect.x))
  const top = Math.max(0, Math.floor(rect.y))
  const right = Math.min(frame.width, Math.ceil(rect.x + rect.width))
  const bottom = Math.min(frame.height, Math.ceil(rect.y + rect.height))
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Cut `clip` out of a rendered frame image drawn at `scale` (the server's
 *  export, say) and encode the piece. */
export async function cropRaster(
  image: Blob,
  clip: ClipRect,
  opts: Pick<RasterOptions, 'scale' | 'type' | 'quality'>,
): Promise<Blob> {
  const bitmap = await createImageBitmap(image)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(clip.width * opts.scale))
  canvas.height = Math.max(1, Math.round(clip.height * opts.scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d canvas')
  ctx.drawImage(bitmap, -Math.round(clip.x * opts.scale), -Math.round(clip.y * opts.scale))
  return encode(canvas, opts)
}

interface InlineOptions {
  rotation?: number
  /** Reproduce the CSS canvas behind a local PNG or JPEG. */
  raster?: boolean
  /** Automatic previews can only fetch public Tondo assets. */
  preview?: boolean
  width: number
  height: number
  signal: AbortSignal
  /** the part of the document the SVG shows, by its viewBox; all of it when unset */
  clip?: ClipRect
  /** painted under the document; transparent when unset */
  background?: string
  /** the SVG is a file someone opens as a page (a browser tab, Quick
   *  Look), not an image drawn here: there the viewer's window is the
   *  viewport, so viewport units and media queries are settled against the
   *  frame first (`FrameViewport`) */
  standalone?: boolean
}

/* a number glued to a viewport unit, not inside a word or a base64 run */
const VIEWPORT_UNIT = /(?<![\w+/=.-])(-?\d*\.?\d+)(s|l|d)?(vh|vw|vmin|vmax)(?![\w+/=])/gi

/** `100vh` as the frame's px, `50vw` as half its width, and so on. */
export function pinViewportUnits(css: string, size: { width: number; height: number }): string {
  return css.replace(VIEWPORT_UNIT, (_whole, amount: string, _kind: string | undefined, unit: string) => {
    const lower = unit.toLowerCase()
    const side =
      lower === 'vh'
        ? size.height
        : lower === 'vw'
          ? size.width
          : lower === 'vmin'
            ? Math.min(size.width, size.height)
            : Math.max(size.width, size.height)
    return `${Math.round(Number(amount) * side * 100) / 10_000}px`
  })
}

// Empty iframes use quirks mode, where html grows to viewport height.
// Parse only a fixed standards-mode shell. Import the cleaned nodes without
// reparsing authored HTML, in a sandbox with scripts and network disabled.
async function loadRasterDocument(win: Window, source: Document, signal: AbortSignal): Promise<HTMLElement> {
  signal.throwIfAborted()
  const doc = win.document
  doc.open()
  doc.write(`<!doctype html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:"><body>`)
  const root = doc.importNode(source.documentElement, true)
  for (const el of root.querySelectorAll('meta, link')) el.remove()

  // A data: stylesheet can supply the background itself. Intrinsic image
  // and font sizes can change its repeat interval even after inlining.
  const loaded = new Promise<void>((resolve) => {
    win.onload = () => resolve()
  })
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    // Fonts can still be loading after the window load event.
    void loaded
      .then(() => doc.fonts.ready)
      .then(() => resolve(), reject)
      .finally(() => signal.removeEventListener('abort', abort))
    doc.documentElement.replaceWith(root)
    doc.close()
  })
  signal.throwIfAborted()
  return root
}

/** When the owner's paint moves to the canvas, explicit inheritance
 *  must still see it. Only direct children and generated content read
 *  from this owner. An inherit further down will see the restored child. */
function clearCanvasPaint(win: Window, live: HTMLElement, owner: HTMLElement) {
  // The offline copy omits metadata. Pair the remaining children in order.
  const children = owner.querySelectorAll(':scope > :not(meta, link)')
  const subjects = [
    ...Array.from(live.children, (child, i) => ({ style: win.getComputedStyle(child), target: children[i] })),
    ...['::before', '::after'].map((pseudo) => ({ style: win.getComputedStyle(live, pseudo), target: pseudo })),
  ]
  const properties = ['background-color', 'background-image']
  const before = subjects.map(({ style }) => properties.map((name) => style.getPropertyValue(name)))
  const clear = (el: HTMLElement) => {
    el.style.setProperty('background-color', 'transparent', 'important')
    el.style.setProperty('background-image', 'none', 'important')
  }
  // Computed styles are live. Pin only properties that actually change.
  const running = new Set(live.getAnimations({ subtree: true }))
  live.style.setProperty('transition', 'none', 'important')
  clear(live)
  // Clearing can start a delayed transition on a child or pseudo-element,
  // masking the change in its computed paint. Cancel it only in the probe.
  for (const animation of live.getAnimations({ subtree: true })) {
    if (!running.has(animation) && 'transitionProperty' in animation) animation.cancel()
  }
  const rules: string[] = []
  for (const [i, { style, target }] of subjects.entries()) {
    for (const [key, property] of properties.entries()) {
      const value = before[i]![key]!
      if (value === style.getPropertyValue(property)) continue
      if (typeof target === 'string') rules.push(`${owner.localName}${target}{${property}:${value}!important}`)
      else if (target instanceof HTMLElement || target instanceof SVGElement)
        target.style.setProperty(property, value, 'important')
    }
  }
  if (rules.length) {
    const sheet = owner.ownerDocument.createElement('style')
    // Important declarations in the first cascade layer win before
    // specificity is compared. Keep it anonymous so authored rules cannot join it.
    sheet.textContent = `@layer { ${rules.join('\n')} }`
    owner.ownerDocument.head.prepend(sheet)
  }
  clear(owner)
}

// The CSS canvas paints to the viewport edges but positions each image
// against the root's border, padding or content box. Padding on the export
// layer extends the painted area without changing that positioning box.
function positioningBox(root: DOMRect, style: CSSStyleDeclaration, origin: string) {
  const inset = (border: string, padding: string) =>
    origin === 'border-box' ? 0 : parseFloat(border) + (origin === 'content-box' ? parseFloat(padding) : 0)
  const left = root.left + inset(style.borderLeftWidth, style.paddingLeft)
  const top = root.top + inset(style.borderTopWidth, style.paddingTop)
  const right = root.right - inset(style.borderRightWidth, style.paddingRight)
  const bottom = root.bottom - inset(style.borderBottomWidth, style.paddingBottom)
  return { left, top, right, bottom }
}

function hasBackground(style: CSSStyleDeclaration): boolean {
  return colorAlphaOf(style.backgroundColor) > 0 || style.backgroundImage !== 'none'
}

/* CSSRule.MEDIA_RULE: the rules come from another window, so `instanceof`
   cannot tell them apart */
const MEDIA_RULE = 4

/** The frame's own viewport, for CSS that will be laid out somewhere else:
 *  viewport units become the frame's px, and `@media` rules are kept or
 *  dropped by what a window of the frame's size matches. A hidden iframe of
 *  that size answers the queries, so every feature (width, orientation,
 *  aspect ratio, the person's color scheme) is judged as the canvas does. */
class FrameViewport {
  private frame: HTMLIFrameElement | null = null
  private readonly size: { width: number; height: number }

  constructor(size: { width: number; height: number }) {
    this.size = size
  }

  /** before url()s are inlined, so no data: URL is ever rewritten */
  units(css: string): string {
    return pinViewportUnits(css, this.size)
  }

  matches(query: string): boolean {
    return !query.trim() || this.window().matchMedia(query).matches
  }

  /** `css` with each top-level `@media` rule unwrapped when the frame
   *  matches it and dropped when not; the rest is the CSSOM's own text. */
  media(css: string): string {
    if (!/@media/i.test(css)) return css
    const doc = this.window().document
    const style = doc.createElement('style')
    style.textContent = css
    doc.head.append(style)
    try {
      const rules = style.sheet?.cssRules
      return rules ? this.serialize(rules) : css
    } finally {
      style.remove()
    }
  }

  /** Inside foreignObject the root is no longer a document root. Measure
   *  its canvas paint in a scriptless, offline copy at the frame size. */
  async background(source: Document, signal: AbortSignal): Promise<string> {
    const win = this.window()
    const root = await loadRasterDocument(win, source, signal)
    const body = root.querySelector('body')
    if (!body) return ''
    const htmlStyle = win.getComputedStyle(root)
    if (htmlStyle.display === 'none') return ''
    const bodyStyle = win.getComputedStyle(body)
    const fromBody = !hasBackground(htmlStyle)
    const paint = fromBody ? bodyStyle : htmlStyle
    if (!hasBackground(paint)) return ''
    if (fromBody && (htmlStyle.contain !== 'none' || bodyStyle.contain !== 'none' || bodyStyle.display === 'none')) {
      return ''
    }

    const bounds = root.getBoundingClientRect()
    const origins = splitCss(paint.backgroundOrigin)
    const mixed = new Set(origins).size > 1
    const layers = mixed ? splitCss(paint.background) : [paint.background]
    const blends = splitCss(paint.backgroundBlendMode)
    const result = layers.map((background, index) => {
      const origin = origins[index % origins.length]!
      const box = positioningBox(bounds, htmlStyle, origin)
      const layer = source.createElement('tondo-background')
      const blend = mixed ? blends[index % blends.length] : paint.backgroundBlendMode
      const css = `
        all: initial !important;
        position: absolute !important;
        left: ${Math.min(0, box.left)}px !important;
        top: ${Math.min(0, box.top)}px !important;
        width: ${Math.max(0, box.right - box.left)}px !important;
        height: ${Math.max(0, box.bottom - box.top)}px !important;
        padding-left: ${Math.max(0, box.left)}px !important;
        padding-top: ${Math.max(0, box.top)}px !important;
        padding-right: ${Math.max(0, this.size.width - box.right)}px !important;
        padding-bottom: ${Math.max(0, this.size.height - box.bottom)}px !important;
        background: ${background} !important;
        ${index === layers.length - 1 ? 'background-blend-mode' : 'mix-blend-mode'}: ${blend} !important;
        background-origin: content-box !important;
        background-clip: border-box !important;
      `
      layer.setAttribute('style', css)
      return new XMLSerializer().serializeToString(layer)
    })
    clearCanvasPaint(win, fromBody ? body : root, fromBody ? source.body : source.documentElement)
    return result.reverse().join('')
  }

  dispose(): void {
    this.frame?.remove()
    this.frame = null
  }

  private serialize(rules: CSSRuleList): string {
    return Array.from(rules, (rule) => {
      if (rule.type !== MEDIA_RULE) return rule.cssText
      const media = rule as CSSMediaRule
      return this.matches(media.media.mediaText) ? this.serialize(media.cssRules) : ''
    }).join('\n')
  }

  private window(): Window {
    if (!this.frame) {
      const frame = document.createElement('iframe')
      frame.sandbox.add('allow-same-origin')
      frame.inert = true
      frame.setAttribute('aria-hidden', 'true')
      frame.tabIndex = -1
      frame.style.cssText = `position:fixed;left:-100000px;top:0;border:0;visibility:hidden;width:${this.size.width}px;height:${this.size.height}px`
      document.body.append(frame)
      /* laid out now, so its media queries see its size */
      void frame.offsetWidth
      this.frame = frame
    }
    const win = this.frame.contentWindow
    if (!win) throw new Error('no viewport to match media against')
    return win
  }
}

/* what would run once the SVG is opened as a page: inline handlers, and
   links or forms into script */
const SCRIPT_URL = /^\s*(javascript|vbscript):/i
const URL_ATTRS = ['href', 'xlink:href', 'src', 'action', 'formaction'] as const

function stripExecutable(doc: Document): void {
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith('on')) el.removeAttribute(attr.name)
    }
    for (const name of URL_ATTRS) {
      if (SCRIPT_URL.test(el.getAttribute(name) ?? '')) el.removeAttribute(name)
    }
  }
}

/* an XML name without a colon (XML 1.0 NCName) */
const NAME_START =
  'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D' +
  '\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}'
const NAME_REST = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040`
const XML_ATTR_NAME = new RegExp(`^(xml:)?[${NAME_START}][${NAME_REST}]*$`, 'u')

/* HTML the XML serializer writes out verbatim but no XML parser reads back,
   which would make the SVG unreadable (and its raster fail): a comment
   holding `--` or ending in `-`, and an attribute named the way only HTML
   allows (`@click`, `:class`, `x-on:click`). Neither paints anything, the
   bindings least of all once the scripts are gone, so both go. A template's
   content is serialized too, though no walk of the document reaches it. */
function dropNonXml(root: Document | DocumentFragment): void {
  const comments = (root.ownerDocument ?? (root as Document)).createTreeWalker(root, NodeFilter.SHOW_COMMENT)
  const found: Node[] = []
  while (comments.nextNode()) found.push(comments.currentNode)
  for (const comment of found) comment.parentNode?.removeChild(comment)
  for (const el of root.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.namespaceURI === null && !XML_ATTR_NAME.test(attr.name)) el.removeAttributeNode(attr)
    }
    if (el instanceof HTMLTemplateElement) dropNonXml(el.content)
  }
}

/** One SVG, sized to the frame, holding the document with every external
 *  resource inlined. Exported for tests. */
export async function inlineDocument(html: string, opts: InlineOptions): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const base = new URL(doc.querySelector('base[href]')?.getAttribute('href') ?? '', document.baseURI).href
  const viewport = new FrameViewport(opts)
  const standalone = opts.standalone ? viewport : null
  try {
    return await inlineInto(doc, base, new ResourceCache(opts.signal, standalone, opts.preview), viewport, opts)
  } finally {
    viewport.dispose()
  }
}

async function inlineInto(
  doc: Document,
  base: string,
  resources: ResourceCache,
  frame: FrameViewport,
  opts: InlineOptions,
): Promise<string> {
  const viewport = opts.standalone ? frame : null
  const units = (css: string) => viewport?.units(css) ?? css
  const settleMedia = (css: string) => viewport?.media(css) ?? css

  /* nothing embeds inside an SVG image: a nested document would be a hole
     in the picture, so a frame holding one is for the server's browser */
  if (doc.querySelector('iframe, object, embed')) throw new Error('the frame embeds a document')
  /* nothing runs inside one either: scripts, and the <base> that has done its job */
  for (const el of doc.querySelectorAll('script, base, link:not([rel~="stylesheet"])')) el.remove()
  stripExecutable(doc)
  dropNonXml(doc)

  const work: Promise<void>[] = []
  for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
    work.push(
      (async () => {
        const href = new URL(link.getAttribute('href') ?? '', base).href
        const css = await resources.text(href)
        const style = doc.createElement('style')
        const media = link.getAttribute('media')
        if (media) style.setAttribute('media', media)
        style.textContent = settleMedia(await inlineCssUrls(units(css), href, resources))
        link.replaceWith(style)
      })(),
    )
  }
  for (const style of doc.querySelectorAll('style')) {
    work.push(
      (async () => {
        style.textContent = settleMedia(await inlineCssUrls(units(style.textContent ?? ''), base, resources))
      })(),
    )
  }
  for (const el of doc.querySelectorAll('[style]')) {
    const inline = units(el.getAttribute('style') ?? '')
    el.setAttribute('style', inline)
    if (!/url\(/i.test(inline)) continue
    work.push(
      (async () => {
        el.setAttribute('style', await inlineCssUrls(inline, base, resources))
      })(),
    )
  }
  for (const img of doc.querySelectorAll('img, input[type="image"], video[poster]')) {
    /* one source per image: the browser picked from srcset by the frame's
       own viewport, which is the width the SVG gets too, so src is right */
    img.removeAttribute('srcset')
    img.removeAttribute('sizes')
    img.removeAttribute('loading')
    const attr = img.tagName === 'VIDEO' ? 'poster' : 'src'
    work.push(inlineAttr(img, attr, base, resources))
  }
  for (const source of doc.querySelectorAll('picture > source')) source.remove()
  for (const image of doc.querySelectorAll('image')) {
    work.push(inlineAttr(image, image.hasAttribute('href') ? 'href' : 'xlink:href', base, resources))
  }
  await Promise.all(work)
  /* a sheet for one media applies or not, judged by the frame's viewport */
  if (viewport) {
    for (const style of doc.querySelectorAll('style[media]')) {
      if (viewport.matches(style.getAttribute('media') ?? '')) style.removeAttribute('media')
      else style.remove()
    }
  }

  const background = opts.raster ? await frame.background(doc, opts.signal) : ''
  // The other WebKit paths still rely on a minimum height for short pages.
  if (!opts.raster && isWebKit()) {
    const sheet = doc.createElement('style')
    sheet.textContent = `:where(html, body) { min-height: ${opts.height}px }`
    doc.head.prepend(sheet)
  }
  /* the XML serializer gives an HTML document's root its xhtml namespace */
  const body = new XMLSerializer().serializeToString(doc.documentElement)
  const { width, height, clip, rotation } = opts
  const output = clip ?? (rotation ? frameExportSize(opts) : opts)
  const box = clip ? ` viewBox="${clip.x} ${clip.y} ${clip.width} ${clip.height}"` : ''
  // The document's :root selectors also match the outer SVG.
  const reset = opts.raster ? ' style="background:none!important"' : ''
  // A separate foreignObject stays behind even negative z-index artwork.
  const layer = (html: string) => `<foreignObject width="${width}" height="${height}">${html}</foreignObject>`
  const ground = opts.background ? `<rect width="${width}" height="${height}" fill="${opts.background}"/>` : ''
  const artwork = ground + (background && layer(background)) + layer(body)
  const content = rotation
    ? `<g transform="translate(${output.width / 2} ${output.height / 2}) rotate(${rotation}) translate(${-width / 2} ${-height / 2})">${artwork}</g>`
    : artwork
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${output.width}" height="${output.height}"${box}${reset}>${content}</svg>`
}

async function inlineAttr(el: Element, attr: string, base: string, resources: ResourceCache): Promise<void> {
  const raw = el.getAttribute(attr)
  if (!raw || isInlineUrl(raw)) return
  el.setAttribute(attr, await inlineUrl(raw, base, resources))
}

/** The data: URL for `ref`, keeping its fragment: `sprite.svg#icon` and
 *  `#svgView(...)` pick what an SVG shows. */
async function inlineUrl(
  ref: string,
  base: string,
  resources: ResourceCache,
  chain?: ReadonlySet<string>,
): Promise<string> {
  const url = new URL(ref, base)
  const fragment = url.hash
  url.hash = ''
  return (await resources.dataUrl(url.href, chain)) + fragment
}

const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi
/* `@import "x.css"` is `@import url("x.css")` without the function */
const CSS_IMPORT_STRING = /@import\s+(['"])([^'"]+)\1/gi

/** Every `url(...)` in `css` that points off the document becomes a data:
 *  URL; a stylesheet it imports is inlined the same way, recursively.
 *  `chain` is the stylesheets being inlined on the way here: one that
 *  imports itself again, however indirectly, is left empty at that point. */
async function inlineCssUrls(
  css: string,
  base: string,
  resources: ResourceCache,
  chain: ReadonlySet<string> = new Set(),
): Promise<string> {
  resources.signal.throwIfAborted()
  css = css.replace(CSS_IMPORT_STRING, '@import url("$2")')
  const refs = [...css.matchAll(CSS_URL)].map((m) => m[2]?.trim() ?? '').filter((ref) => ref && !isInlineUrl(ref))
  if (refs.length === 0) return css
  const replacements = new Map<string, string>()
  await Promise.all(
    [...new Set(refs)].map(async (ref) => {
      replacements.set(ref, await inlineUrl(ref, base, resources, chain))
    }),
  )
  return css.replace(CSS_URL, (whole, _quote: string, ref: string) => {
    const replacement = replacements.get(ref.trim())
    return replacement ? `url("${replacement}")` : whole
  })
}

/** data: carries its own bytes, `#id` points inside the document. A blob:
 *  URL is left to the fetch, which fails for another document's object
 *  URL and so hands the export to the server. */
function isInlineUrl(ref: string): boolean {
  return /^(data:|#|about:)/i.test(ref)
}

/** Fetches, one per URL, as the bytes of everything inlined. A failed
 *  fetch rejects the whole render: a blank where an image belongs is not an
 *  export, and the server's renderer can still load it. */
class ResourceCache {
  private readonly pending = new Map<string, Promise<Blob>>()
  readonly signal: AbortSignal
  /** settles each imported stylesheet as `inlineDocument` does the page's */
  private readonly viewport: FrameViewport | null
  private readonly preview: boolean

  constructor(signal: AbortSignal, viewport: FrameViewport | null, preview = false) {
    this.preview = preview
    this.signal = signal
    this.viewport = viewport
  }

  private blob(url: string): Promise<Blob> {
    let pending = this.pending.get(url)
    if (!pending) {
      // A design can name arbitrary URLs. Zooming must not issue authenticated
      // requests or contact third-party hosts on behalf of a sandboxed iframe.
      if (this.preview) {
        const asset = new URL(url)
        if (
          asset.origin !== location.origin ||
          asset.search ||
          asset.username ||
          asset.password ||
          !/^\/a\/[\w-]+\.\w+$/.test(asset.pathname)
        )
          return Promise.resolve(new Blob())
      }
      pending = fetch(url, {
        signal: this.signal,
        ...(this.preview ? { credentials: 'omit', cache: 'force-cache' } : { credentials: 'same-origin' }),
      }).then((res) => {
        if (!res.ok) throw new Error(`${res.status} fetching ${url}`)
        return res.blob()
      })
      this.pending.set(url, pending)
    }
    return pending
  }

  async text(url: string): Promise<string> {
    return (await this.blob(url)).text()
  }

  async dataUrl(url: string, chain: ReadonlySet<string> = new Set()): Promise<string> {
    const blob = await this.blob(url)
    if (blob.type.startsWith('text/css')) {
      /* a stylesheet imported by another: its own url()s resolve against
         it, and an import cycle ends where it started */
      if (chain.has(url)) return 'data:text/css,'
      const own = this.viewport ? this.viewport.units(await blob.text()) : await blob.text()
      const inlined = await inlineCssUrls(own, url, this, new Set(chain).add(url))
      const css = this.viewport ? this.viewport.media(inlined) : inlined
      return toDataUrl(new Blob([css], { type: 'text/css' }))
    }
    return toDataUrl(blob)
  }
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('could not read resource'))
    reader.readAsDataURL(blob)
  })
}

interface DrawOptions extends RasterOptions {
  rotation?: number
  transparent?: boolean
  width: number
  height: number
}

/** Draw the SVG onto a canvas at `scale` and encode it, the whole frame
 *  or the `clip` of it. Frames sit on white paper in the editor. Standalone
 *  shapes and images have no paper, and PNG can keep their alpha. */
async function drawSvg(svg: string, opts: DrawOptions): Promise<Blob> {
  return encode(await paintSvg(svg, opts), opts)
}

async function paintSvg(
  svg: string,
  opts: Omit<DrawOptions, 'type'> & { type?: RasterType },
): Promise<HTMLCanvasElement> {
  /* a data: URL, not a blob: one — Chromium taints the canvas for a
     foreignObject SVG drawn from a blob URL, and the export needs toBlob */
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, opts.signal)
  const output = opts.clip ?? (opts.rotation ? frameExportSize(opts) : opts)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(output.width * opts.scale))
  canvas.height = Math.max(1, Math.round(output.height * opts.scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d canvas')
  const width = Math.max(1, Math.round(opts.width * opts.scale))
  const height = Math.max(1, Math.round(opts.height * opts.scale))
  if (opts.rotation) {
    // Turn the final bitmap. Changing the SVG viewport first would also
    // change the document's media queries and viewport-relative units.
    ctx.fillStyle = '#fff'
    if (opts.type === 'jpeg') ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((opts.rotation * Math.PI) / 180)
    ctx.translate(-width / 2, -height / 2)
    if (!opts.transparent) ctx.fillRect(0, 0, width, height)
  } else if (!opts.transparent) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  /* the whole frame is drawn at scale, shifted so the clip lands at the origin */
  ctx.drawImage(
    image,
    -Math.round((opts.clip?.x ?? 0) * opts.scale),
    -Math.round((opts.clip?.y ?? 0) * opts.scale),
    width,
    height,
  )
  return canvas
}

function loadImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const abort = () => reject(signal?.reason ?? new Error('render aborted'))
    signal?.addEventListener('abort', abort, { once: true })
    image.onload = () => {
      signal?.removeEventListener('abort', abort)
      resolve(image)
    }
    image.onerror = () => {
      signal?.removeEventListener('abort', abort)
      reject(new Error('the document could not be drawn'))
    }
    image.src = url
  })
}

function encode(canvas: HTMLCanvasElement, opts: Pick<RasterOptions, 'type' | 'quality'>): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('could not encode the image'))),
        opts.type === 'jpeg' ? 'image/jpeg' : 'image/png',
        opts.type === 'jpeg' ? (opts.quality ?? 0.9) : undefined,
      )
    } catch (error) {
      /* a tainted canvas throws a SecurityError here */
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
