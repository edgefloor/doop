import { imageDecode, imagesLoading } from './imageQueue'
import { paintBlocked } from './morph'
import { cancelAnimationFrame, clearTimeout, requestAnimationFrame, setTimeout } from './timers'

// Only a promoted preview pays for this check. A stylesheet can introduce both
// fonts and backgrounds long after the HTML acknowledgement.
const failedSheets = new WeakMap<HTMLLinkElement, string>()

export function recordSheetError(event: Event) {
  const link = event.target
  if (link instanceof HTMLLinkElement && link.relList.contains('stylesheet')) failedSheets.set(link, link.href)
}

function sheets() {
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')) {
    if (link.disabled || (link.media && !matchMedia(link.media).matches)) continue
    if (!link.sheet) return failedSheets.get(link) === link.href ? 'failed' : 'pending'
  }
  return 'loaded'
}

function images() {
  for (const img of document.images) {
    if (!img.currentSrc && !img.src && !img.srcset) continue
    if (img.loading === 'lazy') {
      const box = img.getBoundingClientRect()
      if (box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) continue
    }
    const decode = imageDecode(img)
    if (!img.complete || decode === 'pending') return 'pending'
    if (!img.naturalWidth || decode === 'failed') return 'failed'
  }
  return 'loaded'
}

function backgroundSources() {
  const urls = new Set<string>()
  for (const el of document.querySelectorAll('*')) {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    for (const match of style.backgroundImage.matchAll(/url\("([^"]+)"\)/g)) urls.add(match[1]!)
  }
  return urls
}

export type PreviewStatus = 'ready' | 'failed' | 'timeout' | 'superseded'

// The queue deadline only releases a network slot. A stalled or broken
// image is still not proof the live document can replace the cover.
export function waitForPreview(done: (status: PreviewStatus) => void) {
  let stopped = false
  let tick = 0
  let background: HTMLImageElement | undefined
  const decoded = new Set<string>()
  const expires = performance.now() + 10_000
  const deadline = setTimeout(() => finish('timeout'), 10_000)
  function stop() {
    stopped = true
    cancelAnimationFrame(tick)
    clearTimeout(deadline)
    background?.removeAttribute('src')
  }
  function finish(status: PreviewStatus) {
    if (stopped) return
    stop()
    done(performance.now() >= expires ? 'timeout' : status)
  }
  function busy() {
    if (paintBlocked() || imagesLoading() || document.fonts.status === 'loading') return true
    const styles = sheets()
    const pictures = images()
    if (styles === 'failed' || pictures === 'failed') {
      finish('failed')
      return true
    }
    return styles === 'pending' || pictures === 'pending'
  }
  function sample() {
    if (stopped) return
    if (busy()) {
      if (!stopped) tick = requestAnimationFrame(sample)
    } else void check().catch(() => finish('failed'))
  }

  async function check() {
    // Force style resolution before reading fonts.ready. A resolved promise
    // from before layout may belong to a document with no web fonts yet.
    const sources = backgroundSources()
    await document.fonts.ready
    if (stopped) return
    // Reuse the browser's image cache, probing one distinct CSS source at a
    // time. Never attach these probes or retain the decoded images.
    for (const url of sources) {
      if (decoded.has(url)) continue
      background = new Image()
      background.src = url
      await background.decode()
      if (stopped) return
      background = undefined
      decoded.add(url)
    }
    let painted = false
    function confirm() {
      if (busy()) return sample()
      if (!painted) {
        painted = true
        tick = requestAnimationFrame(confirm)
        return
      }
      // A load handler can add images or change the background.
      for (const url of backgroundSources()) {
        if (!decoded.has(url)) return sample()
      }
      for (const face of document.fonts) if (face.status === 'error') return finish('failed')
      if (busy()) return sample()
      finish('ready')
    }
    tick = requestAnimationFrame(confirm)
  }

  tick = requestAnimationFrame(sample)
  return () => finish('superseded')
}
