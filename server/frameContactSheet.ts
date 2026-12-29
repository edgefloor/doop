import sharp from 'sharp'
import { PREVIEW_MAX_HEIGHT, type Frame } from '../shared/types.ts'
import { renderStamp, stampCurrent } from './styleVersion.ts'
import { render } from './thumbs.ts'
import { RetryLaterError } from './retryLater.ts'

export const MAX_PREVIEWS = 6

/** Compare designs at their own aspect ratios. Only numeric canvas labels go into
 * the sheet. Titles and page names stay in the accompanying data, never in SVG. */
export async function frameContactSheet(entries: { frame: Frame; number: number }[], signal?: AbortSignal) {
  const tiles = []
  // Reuse delivery's bounded, animation-settled render. The stored dashboard
  // thumbnail may predate a human edit. Stop scheduling work on cancellation.
  for (const { frame, number } of entries) {
    signal?.throwIfAborted()
    const stamp = renderStamp(frame)
    const input = await render(frame, stamp, 'export')
    const { width, height } = await sharp(input).metadata()
    tiles.push({ frame, number, stamp, input, width, height, cropped: frame.height > PREVIEW_MAX_HEIGHT })
  }
  signal?.throwIfAborted()
  const image = await composeContactSheet(tiles)
  if (tiles.some(({ frame, stamp }) => !stampCurrent(frame, stamp)))
    throw new RetryLaterError('A design changed during preview. Restart the search.')
  return image
}

/** Lay out already rendered images so a review can reuse its exact screenshots. */
export async function composeContactSheet(
  tiles: { number: number; input: Buffer; width: number; height: number; cropped?: boolean }[],
) {
  const columns = tiles.length === 4 ? 2 : Math.min(tiles.length, 3)
  const gap = 16
  const label = 32
  const cellWidth = Math.max(100, ...tiles.map((tile) => tile.width))
  const width = columns * (cellWidth + gap) + gap
  let height = gap
  let y = gap
  const layers = tiles.flatMap((tile, index, all) => {
    const x = gap + (index % columns) * (cellWidth + gap)
    if (index % columns === 0) {
      y = height
      height += label + Math.max(...all.slice(index, index + columns).map((t) => t.height)) + gap
    }
    const inset = Math.floor((cellWidth - tile.width) / 2)
    const crop = tile.cropped ? ' · top' : ''
    const caption = `<svg xmlns="http://www.w3.org/2000/svg" width="${cellWidth}" height="${label}"><text x="${Math.min(inset, cellWidth - 100)}" y="21" font-family="sans-serif" font-size="16" font-weight="bold" fill="#222">#${tile.number}${crop}</text></svg>`
    return [
      { input: Buffer.from(caption), top: y, left: x },
      { input: tile.input, top: y + label, left: x + inset },
    ]
  })
  return sharp({ create: { width, height, channels: 3, background: '#eeeeee' } })
    .composite(layers)
    .jpeg({ quality: 90 })
    .toBuffer()
}
