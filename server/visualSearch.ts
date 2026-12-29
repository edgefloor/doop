import * as backgrounds from './backgrounds.ts'
import { env } from './env.ts'
import * as images from './imageSearch.ts'
import { describeInspiration, INSPIRATION_USAGE_NOTE, searchInspiration } from './inspiration.ts'

/** One ordered set of candidates for Orbit and MCP. The caller handles
 * availability, limits, empty results and its own tool response format. */
export type SearchBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
type Thumbnail = { data: string; mime: string }

function line(text: string): SearchBlock {
  return { type: 'text', text }
}

// Fetch in parallel. Keep every caption paired with its candidate even if
// a thumbnail fails or the downloads complete in a different order.
async function candidates<T>(
  items: T[],
  thumbnail: (item: T) => Promise<Thumbnail | null>,
  describe: (item: T, index: number) => string,
): Promise<SearchBlock[]> {
  const thumbs = await Promise.all(items.map(thumbnail))
  const blocks: SearchBlock[] = []
  items.forEach((item, index) => {
    const thumb = thumbs[index]
    if (thumb) blocks.push({ type: 'image', data: thumb.data, mimeType: thumb.mime })
    blocks.push(line(describe(item, index)))
  })
  return blocks
}

export async function photoResults(query: string, options: { orientation?: images.PhotoOrientation; count?: number }) {
  const photos = await images.searchPhotos(query, options)
  if (!photos.length) return
  const body = await candidates(
    photos,
    (photo) => images.fetchThumb(photo.thumb_url),
    (p, i) =>
      `#${i + 1}${p.alt ? ` — ${p.alt}` : ''} (${p.width}×${p.height}, avg ${p.avg_color}, by ${p.photographer})\nimage_url: ${p.image_url}`,
  )
  return [line(`${photos.length} photo(s) for "${query}" — thumbnails below, pick by number:`), ...body]
}

export async function backgroundResults(options: backgrounds.BrowseOptions) {
  const listing = backgrounds.browseBackgrounds(options, env.BETTER_AUTH_URL)
  if (!listing.results.length) return
  const body = await candidates(listing.results, (r) => backgrounds.fetchThumb(r.id), backgrounds.describeBackground)
  return [line(backgrounds.listHeadline(listing, options.query)), ...body, line(backgrounds.BACKGROUND_USAGE_NOTE)]
}

export async function inspirationResults(query: string, count = 4) {
  const results = await searchInspiration(query, count)
  if (!results.length) return
  const body = await candidates(results, (r) => images.fetchThumb(r.thumb_url), describeInspiration)
  return [
    line(`${results.length} exemplar(s) for "${query}" — study each thumbnail with its style facts:`),
    ...body,
    line(INSPIRATION_USAGE_NOTE),
  ]
}

export async function logoResults(query: string, count?: number) {
  const { brands, vector } = await images.lookupLogos(query, count)
  if (!brands.length && !vector.length) return
  const logos = await candidates(
    brands,
    async (brand) => brand.thumb ?? images.fetchThumb(brand.thumb_url),
    (b, i) =>
      `#${i + 1} — ${b.name} (${b.domain})${b.source === 'favicon' ? ' · favicon' : ''}\nlogo_url: ${b.logo_url}`,
  )
  const marks = vector.length
    ? [line(`Open-source vector marks:\n${vector.map((v) => `${v.id} → ${v.svg_url}`).join('\n')}`)]
    : []
  const body = images.vectorFirst(brands, vector) ? [...marks, ...logos] : [...logos, ...marks]
  return [line(`Logo results for "${query}":`), ...body, line(images.LOGO_USAGE_NOTE)]
}
