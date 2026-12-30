import { STAGE_PIXELS } from '../../shared/stagePreview'

// Reuse decoded thumbnails across zooms on the same stage. Bound both
// the JPEG bytes and the decoded area, including out-of-view entries.
const MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 256

interface Preview {
  image: HTMLImageElement
  bytes: number
  pixels: number
}

export class StagePreviewCache {
  private entries = new Map<string, Preview>()
  private bytes = 0
  private pixels = 0

  get(url: string) {
    const entry = this.entries.get(url)
    if (entry) {
      this.entries.delete(url)
      this.entries.set(url, entry)
    }
    return entry?.image
  }

  put(url: string, image: HTMLImageElement, bytes: number) {
    const pixels = image.naturalWidth * image.naturalHeight
    if (bytes > MAX_BYTES || pixels > STAGE_PIXELS) return
    this.remove(url)
    this.entries.set(url, { image, bytes, pixels })
    this.bytes += bytes
    this.pixels += pixels
    for (const key of this.entries.keys()) {
      if (this.bytes <= MAX_BYTES && this.pixels <= STAGE_PIXELS && this.entries.size <= MAX_ENTRIES) break
      this.remove(key)
    }
  }

  private remove(url: string) {
    const entry = this.entries.get(url)
    if (!entry) return
    this.bytes -= entry.bytes
    this.pixels -= entry.pixels
    this.entries.delete(url)
  }
}
