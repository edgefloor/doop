import { clearTimeout, setTimeout } from './timers'

// An <img> starts loading as soon as its sources enter the live document.
// Keep them out of imported subtrees until a slot is free. Rebuild only the
// waiting list on a morph, letting unchanged images finish in place.
type Source = { src: string | null; srcset: string | null; picture: (string | null)[] }
const waiting = new Map<HTMLImageElement, Source>()
const active = new Map<HTMLImageElement, number>()

// A slot may be released before its decode finishes. Keep the outcome
// separate from scheduling so neither a deadline nor a rejection is ready.
type Decode = { status: 'pending' | 'decoded' | 'failed' }
const decodes = new WeakMap<HTMLImageElement, Decode>()
export function imageDecode(img: HTMLImageElement) {
  return decodes.get(img)?.status
}

function sources(img: HTMLImageElement) {
  return img.parentElement?.tagName === 'PICTURE' ? [...img.parentElement.querySelectorAll(':scope > source')] : []
}

function read(img: HTMLImageElement): Source {
  return {
    src: img.getAttribute('src'),
    srcset: img.getAttribute('srcset'),
    picture: sources(img).map((el) => el.getAttribute('srcset')),
  }
}

function applySource(img: HTMLImageElement, source?: Source) {
  sources(img).forEach((el, i) => {
    const value = source?.picture[i]
    if (value == null) el.removeAttribute('srcset')
    else el.setAttribute('srcset', value)
  })
  for (const attr of ['srcset', 'src'] as const) {
    const value = source?.[attr]
    if (value == null) img.removeAttribute(attr)
    else img.setAttribute(attr, value)
  }
}

function pump() {
  for (const [img, source] of waiting) {
    if (active.size >= 2) return
    waiting.delete(img)
    if (!img.isConnected || img.hasAttribute('src') || img.hasAttribute('srcset')) continue
    applySource(img, source)
    // Do not force an author-lazy image to decode outside the viewport.
    if (img.loading === 'lazy') continue
    const decode: Decode = { status: 'pending' }
    decodes.set(img, decode)
    const release = () => {
      if (active.get(img) !== deadline) return
      clearTimeout(deadline)
      active.delete(img)
      pump()
    }
    // A stalled remote host must not hold the rest of the design forever.
    const deadline = setTimeout(release, 8000)
    active.set(img, deadline)
    void img.decode().then(
      () => {
        decode.status = 'decoded'
        release()
      },
      () => {
        decode.status = 'failed'
        release()
      },
    )
  }
}

export function prepareImages(doc: Document, bounded: boolean) {
  waiting.clear()
  if (!bounded) return
  const desired = Array.from(doc.images, (img) => {
    const source = read(img)
    applySource(img)
    return source
  })
  return () => {
    // Before scripts run, the morph has the same image order as the parsed document.
    desired.forEach((source, i) => {
      const img = document.images[i]
      if (!img) return
      const current = read(img)
      if (
        current.src === source.src &&
        current.srcset === source.srcset &&
        source.picture.every((value, i) => value === current.picture[i])
      )
        return
      decodes.delete(img)
      applySource(img)
      if (source.src !== null || source.srcset !== null || source.picture.some(Boolean)) waiting.set(img, source)
    })
    // An obsolete decode can hang even after the browser dropped its
    // source. Give the slot to the current document immediately.
    for (const [img, deadline] of active) {
      if (img.isConnected && decodes.has(img)) continue
      if (!img.isConnected) applySource(img)
      clearTimeout(deadline)
      active.delete(img)
    }
    pump()
  }
}

// A save made before all slots opened still carries the original URLs.
// The caller serializes the clone without inserting it into the document.
export function restoreImageSources(root: HTMLElement) {
  if (!waiting.size) return
  const copies = root.querySelectorAll('img')
  Array.from(document.images).forEach((img, i) => {
    const source = waiting.get(img)
    if (source && copies[i] && !img.hasAttribute('src') && !img.hasAttribute('srcset')) applySource(copies[i], source)
  })
}

export function imagesQueued() {
  return waiting.size > 0
}

export function imagesLoading() {
  return active.size > 0 || imagesQueued()
}
