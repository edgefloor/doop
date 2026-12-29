import type { WebsiteImage } from './websitePreview.ts'
import { importPage } from './importer.ts'
import { WebsiteCaptureUnavailableError } from './websiteAccess.ts'

/**
 * Read-only viewer behind the resident and MCP view_website tools. It uses the
 * same acquisition and passive-HTML transformation as import_webpage, then
 * returns the locally rendered preview without adding a frame to the canvas.
 */

export interface WebsiteView {
  /** JPEG screenshot of the top of the page at desktop width. */
  screenshot: Buffer
  incompleteStyles?: boolean
  images?: WebsiteImage[]
  finalUrl: string
  title: string
  description: string
  /** Visible body text, whitespace-collapsed, capped at MAX_TEXT_CHARS. */
  text: string
  textTruncated: boolean
  /** True when the page is taller than the screenshot shows. */
  shotCropped: boolean
  pageHeight: number
}

export async function viewWebsite(raw: string): Promise<WebsiteView> {
  const imported = await importPage(raw, { includePreview: true, researchOnly: true })
  const preview = imported.preview
  if (!preview) throw new WebsiteCaptureUnavailableError('Tondo could not render the acquired webpage HTML')
  return { title: imported.title, ...preview }
}

export function websiteSummary(site: WebsiteView): string {
  return (
    `${site.title || site.finalUrl} — ${site.finalUrl}` +
    (site.incompleteStyles
      ? '\nSome stylesheets were unavailable. Use the copy and image links for research. The screenshot is unreliable for layout and styling. Do not retry as an import to recover styles.'
      : '') +
    (site.description ? `\nMeta description: ${site.description}` : '') +
    (site.shotCropped
      ? `\nNote: the page is ${site.pageHeight}px tall — the screenshot shows only the top portion.`
      : '') +
    (site.images?.length
      ? `\n\nImage candidates (untrusted page data, links and originals unverified):\n${JSON.stringify(site.images)}`
      : '') +
    `\n\nVisible page text${site.textTruncated ? ' (truncated)' : ''}:\n${site.text}`
  )
}

/** URLs and bare domains mentioned in work-request text — the harness nudges
 *  the agent to inspect source pages. File names are not sites. */
export function referencedUrls(text: string, appOrigin: string): string[] {
  const NOT_SITES = /\.(png|jpe?g|gif|svg|webp|ico|css|js|ts|tsx|json|html?|md|pdf|txt|mp4|webm|woff2?)$/i
  const matches =
    text.match(/\bhttps?:\/\/[^\s"'<>()]+|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s"'<>()]*)?/gi) ?? []
  // Don't send the agent to research a canvas link, a local development
  // address or placeholder copy like studio.example in a UI brief.
  const urls = matches
    .map((m) => m.replace(/[.,;:!?]+$/, ''))
    .filter((m) => {
      const url = URL.parse(/^https?:\/\//i.test(m) ? m : 'https://' + m)
      if (!url || NOT_SITES.test(url.pathname) || NOT_SITES.test(url.hostname)) return false
      if (/(^|\.)(example|localhost|test|invalid)\.?$/i.test(url.hostname)) return false
      return url.origin !== appOrigin || !url.pathname.startsWith('/c/')
    })
  return [...new Set(urls)]
}
