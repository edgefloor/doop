export interface WebsiteImage {
  src: string
  alt: string
  width: number
  height: number
  page?: string
  original?: string
}

/** @isolated - Runs in the passive preview with scripts disabled. Read existing
 * markup only. Never fetch a linked page or an advertised original here. */
export function readWebsitePreview(finalUrl: string) {
  const description = document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ?? ''
  const text = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
  const visualElements = Array.from(
    document.querySelectorAll<HTMLElement | SVGElement>('img, video, svg, input, select'),
  )
  const hasVisualContent = visualElements.some((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const visible =
      rect.width >= 2 &&
      rect.height >= 2 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0'
    if (!visible) return false
    if (element instanceof HTMLImageElement) return element.complete && element.naturalWidth > 0
    if (element instanceof HTMLVideoElement) return element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    if (element instanceof SVGElement) return element.childElementCount > 0
    return element instanceof HTMLInputElement || element instanceof HTMLSelectElement
  })

  const images: WebsiteImage[] = []
  const site = new URL(finalUrl)
  const seen = new Set<string>()
  const imagePath = /\.(avif|gif|jpe?g|png|svg|webp)$/i
  // Only surface a foreign host when the guarded preview really loaded an
  // image from it. Never follow a link to discover a higher resolution.
  const linkFor = (raw: string | null, kind: 'page' | 'image', cdn?: string) => {
    if (!raw || raw.length > 512 || !URL.canParse(raw, document.baseURI)) return
    const url = new URL(raw, document.baseURI)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return
    if (url.username || url.password || url.hash || url.href.length > 512) return
    if (url.origin !== site.origin && (url.origin !== cdn || url.protocol !== 'https:')) return
    if (kind === 'page') return url.origin === site.origin && !url.search ? url.href : undefined
    if (!imagePath.test(url.pathname)) return
    // Size and format only. Never return signed links or strip arbitrary
    // parameters to manufacture an address the page did not supply.
    for (const [key, value] of url.searchParams) {
      if (/^(w|h|width|height|q|quality|dpr)$/.test(key) && /^\d{1,5}(\.\d{1,2})?$/.test(value)) continue
      if (/^(fm|format)$/.test(key) && /^(auto|avif|webp|jpe?g|png)$/.test(value)) continue
      if (key === 'fit' && /^(crop|cover|contain|fill|max|min|clip)$/.test(value)) continue
      if (key === 'auto' && /^(format|compress)(,(format|compress))?$/.test(value)) continue
      return
    }
    return url.href
  }
  // Restrict alternatives to the selected picture source. A mobile crop
  // and a desktop crop in different <source> elements can depict different things.
  const largerSource = (element: HTMLImageElement, src: string, cdn?: string) => {
    const picture = element.closest('picture')
    const sets = picture ? [...picture.querySelectorAll('source'), element] : [element]
    for (const source of sets) {
      if (source instanceof HTMLSourceElement && source.media && !matchMedia(source.media).matches) continue
      const set = source.srcset
      if (!set || set.length > 8192) continue
      // Commas inside a URL (e.g. auto=format,compress) are valid.
      const choices = []
      for (const match of set.matchAll(/(?:^|,)\s*(\S+)\s+(\d+(?:\.\d+)?)([wx])\s*(?=,|$)/g)) {
        const url = linkFor(match[1]!, 'image', cdn)
        if (url) choices.push({ url, size: Number(match[2]), unit: match[3] })
      }
      const current =
        choices.find((item) => item.url === src) ??
        (source === element && element.src === src ? { url: src, size: 1, unit: 'x' } : undefined)
      if (!current) continue
      const largest = choices.reduce(
        (best, item) => (item.unit === current.unit && item.size > best.size ? item : best),
        current,
      )
      if (largest !== current) return largest.url
    }
  }
  let remaining = 3600
  for (const element of visualElements) {
    if (!(element instanceof HTMLImageElement)) continue
    const cdn = element.naturalWidth && element.currentSrc ? new URL(element.currentSrc).origin : undefined
    const src = linkFor(element.currentSrc || element.getAttribute('src'), 'image', cdn)
    if (!src || seen.has(src)) continue
    const width = element.naturalWidth || Number(element.getAttribute('width')) || element.width
    const height = element.naturalHeight || Number(element.getAttribute('height')) || element.height
    if (
      Math.max(width, height) < 120 ||
      Math.min(width, height) < 32 ||
      !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    )
      continue
    const item: WebsiteImage = { src, alt: element.alt.trim().slice(0, 100), width, height }
    const href = element.closest('a[href]')?.getAttribute('href') ?? null
    const link = linkFor(href, 'page')
    if (link && link !== site.href && !imagePath.test(link)) item.page = link
    const original =
      [element.getAttribute('data-large_image'), href]
        .map((raw) => linkFor(raw, 'image', cdn))
        .find((url) => url && url !== src) ?? largerSource(element, src, cdn)
    if (original && original !== src) item.original = original
    const size = JSON.stringify(item).length + 1
    if (size > remaining) continue
    remaining -= size
    seen.add(src)
    images.push(item)
    if (images.length === 12) break
  }
  return { description, text, hasVisualContent, pageHeight: document.documentElement.scrollHeight, images }
}
