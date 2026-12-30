import { STAGE_PIXELS } from '../../shared/stagePreview'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 256

interface Preview {
  image: HTMLImageElement
  bytes: number
  pixels: number
  scope?: object
}

// A stage has one budget, including while its styles change. Attached
// images (including covers) still cost pixels. Evict detached images first,
// and reserve room for each decode before handing its URL to the browser.
export class StagePreviewCache {
  private entries = new Map<string, Preview>()
  private bytes = 0
  private pixels = 0
  private waiting = new Set<(pixels: number, bytes: number) => void>()
  private scheduled = false
  private scope?: object
  private invalidated = false

  setScope(scope: object) {
    this.scope = scope
    this.invalidated = true
    this.changed()
  }

  get(url: string, scope?: object, host?: HTMLElement) {
    const entry = this.entries.get(url)
    if (!entry || entry.scope !== scope || (entry.image.parentNode && entry.image.parentNode !== host)) return
    this.entries.delete(url)
    this.entries.set(url, entry)
    return entry.image
  }

  // When a frame returns at another zoom or revision, use its last pixels
  // until the exact image arrives. Never count this as a delivery.
  fallback(frameId: string, scope: object) {
    let image: HTMLImageElement | undefined
    for (const [key, entry] of this.entries) {
      if (entry.scope === scope && !entry.image.parentNode && key.startsWith(`/i/${frameId}.jpg?`)) image = entry.image
    }
    return image
  }

  // The planner knows dimensions, but compressed size varies with the
  // artwork. Only other attached tiles constrain the next JPEG long term.
  encodedRoom(replacing: Element | null) {
    let room = MAX_BYTES
    for (const entry of this.entries.values()) {
      if (entry.image.parentNode && entry.image !== replacing) room -= entry.bytes
    }
    return room
  }

  private fits(pixels: number, bytes: number) {
    return this.bytes + bytes <= MAX_BYTES && this.pixels + pixels <= STAGE_PIXELS
  }

  reserve(pixels: number, bytes: number, replacing?: Element | null) {
    if (pixels > STAGE_PIXELS || bytes > MAX_BYTES) return
    for (const [key, entry] of this.entries) {
      if (this.fits(pixels, bytes)) break
      if (!entry.image.parentNode) this.remove(key, entry)
    }
    // At capacity allow one replacement decode to overlap its own tile.
    // Charge both until decode finishes so another swap waits. A cancelled
    // or failed decode leaves the visible image intact.
    if (!this.fits(pixels, bytes)) {
      if (!replacing || !this.fits(0, 0)) return
      const old = [...this.entries.values()].find((entry) => entry.image === replacing)
      if (!old || !this.fits(pixels - old.pixels, bytes - old.bytes)) return
    }
    this.pixels += pixels
    this.bytes += bytes
    return () => {
      this.pixels -= pixels
      this.bytes -= bytes
      this.changed()
    }
  }

  put(url: string, image: HTMLImageElement, bytes: number, scope?: object) {
    const pixels = image.naturalWidth * image.naturalHeight
    const old = this.entries.get(url)
    if (old?.image.parentNode) return false
    if (old) this.remove(url, old)
    if (!pixels || !this.reserve(pixels, bytes)) return false
    this.entries.set(url, { image, bytes, pixels, scope })
    this.trim()
    this.changed()
    return true
  }

  // Wait without holding a blob, network slot or timer. A cover may be
  // attached for much longer than a network retry delay.
  whenAvailable(pixels: number, bytes: number, resume: () => void, replacing?: Element | null) {
    const previous = replacing && [...this.entries.values()].find((entry) => entry.image === replacing)
    const check = (freePixels: number, freeBytes: number) => {
      if (previous?.image.parentNode) {
        freePixels += previous.pixels
        freeBytes += previous.bytes
      }
      if (pixels > freePixels || bytes > freeBytes) return
      this.waiting.delete(check)
      resume()
    }
    this.waiting.add(check)
    return () => this.waiting.delete(check)
  }

  private trim() {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MAX_ENTRIES) break
      if (!entry.image.parentNode) this.remove(key, entry)
    }
  }

  changed() {
    // Defer until React finishes transferring the image to its new host.
    if (this.scheduled || (!this.invalidated && !this.waiting.size && this.entries.size <= MAX_ENTRIES)) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.trim()
      let pixels = STAGE_PIXELS - this.pixels
      let bytes = MAX_BYTES - this.bytes
      this.invalidated = false
      for (const [key, entry] of this.entries) {
        const obsolete = this.scope && entry.scope !== this.scope
        if (entry.image.parentNode) {
          if (obsolete) this.invalidated = true
          continue
        }
        pixels += entry.pixels
        bytes += entry.bytes
        if (obsolete) this.remove(key, entry)
      }
      this.waiting.forEach((check) => check(pixels, bytes))
    })
  }

  private remove(url: string, entry: Preview) {
    this.bytes -= entry.bytes
    this.pixels -= entry.pixels
    this.entries.delete(url)
  }
}
