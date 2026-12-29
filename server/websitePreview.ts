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
  const localLink = (raw: string | null) => {
    if (!raw || raw.length > 512 || !URL.canParse(raw, document.baseURI)) return
    const url = new URL(raw, document.baseURI)
    if (
      url.protocol !== site.protocol ||
      url.origin !== site.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.href.length > 512
    )
      return
    return url.href
  }
  let remaining = 3600
  for (const element of visualElements) {
    if (!(element instanceof HTMLImageElement)) continue
    const src = localLink(element.currentSrc || element.getAttribute('src'))
    if (!src || seen.has(src) || !imagePath.test(src)) continue
    const width = element.naturalWidth || Number(element.getAttribute('width')) || element.width
    const height = element.naturalHeight || Number(element.getAttribute('height')) || element.height
    if (
      Math.max(width, height) < 120 ||
      Math.min(width, height) < 32 ||
      !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    )
      continue
    const item: WebsiteImage = { src, alt: element.alt.trim().slice(0, 100), width, height }
    const link = localLink(element.closest('a[href]')?.getAttribute('href') ?? null)
    if (link && link !== site.href && !imagePath.test(link)) item.page = link
    const original = localLink(element.getAttribute('data-large_image')) ?? link
    if (original && original !== src && imagePath.test(original)) item.original = original
    const size = JSON.stringify(item).length + 1
    if (size > remaining) continue
    remaining -= size
    seen.add(src)
    images.push(item)
    if (images.length === 12) break
  }
  return { description, text, hasVisualContent, pageHeight: document.documentElement.scrollHeight, images }
}
