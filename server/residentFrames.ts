import { setImmediate as nextTurn } from 'node:timers/promises'
import { z } from 'zod'
import { canvasPages, framePageId } from '../shared/pages.ts'
import { TONDO_ATTR } from '../shared/tondoAttrs.ts'
import type { Canvas, Frame } from '../shared/types.ts'
import { isFrameMidStream } from './actions/playback.ts'
import { readActorStreams } from './actorFrames.ts'
import { appliedRevision } from './actorWriters.ts'
import { htmlLoaded, loadedHtmlLength } from './frameHtml.ts'
import { MAX_PARSE_HERE } from './frameMaps.ts'
import { searchFrameText } from './frameTextSearch.ts'
import { isPending, pendingFrames } from './propagation.ts'
import { RetryLaterError } from './retryLater.ts'
import { store } from './store.ts'
import { filedOutline } from './storedText.ts'

const SEARCH_FRAMES = 12
const SEARCH_CHARS = 512 * 1024

export const frameListDescription = `Find frames by name, page or design text. Returns IDs and canvas-wide numbers in order. With text, scan up to ${SEARCH_FRAMES} candidates for static copy and show up to three excerpts per frame with existing element IDs. Pass next_offset as offset even after an empty page. Incomplete results can have more pages, skipped frames, pending updates or truncated matches. Use inspect_frame to confirm visibility, position and the intended match before editing.`

export const frameListParameters = z.object({
  query: z.string().optional().describe('Case-insensitive substring of the frame name'),
  text: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe('Literal design text, ignoring case and whitespace differences. Combines with query and page_id.'),
  page_id: z.string().optional(),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Number of frames matching the name and page to skip, before searching their text'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe('Maximum frames to return, default 20. With text, also limits candidates scanned.'),
})

type FrameListInput = z.infer<typeof frameListParameters>

/** Frame numbers follow the canvas order, including when a search skips other frames. */
function candidates(canvas: Canvas, { query, page_id, offset = 0, limit = 20, text }: FrameListInput) {
  const needle = query?.trim().toLowerCase()
  const size = text ? Math.min(limit, SEARCH_FRAMES) : limit
  const frames = []
  let number = 0
  let matches = 0
  for (const frame of canvas.frames) {
    if (frame.demo) continue
    number++
    if (needle && !frame.name.toLowerCase().includes(needle)) continue
    const pageId = framePageId(canvas, frame)
    if (page_id && pageId !== page_id) continue
    if (matches++ < offset) continue
    if (frames.length === size) return { frames, next_offset: offset + size }
    frames.push({
      frame,
      updatedAt: frame.updatedAt,
      rendered: frame.rendered,
      summary: { number, id: frame.id, name: frame.name, pageId },
    })
  }
  return { frames, next_offset: null }
}

/** Outlines contain lengths, not prose. Use one already available, without waking every
 *  frame missing an outline. Reserve room for a full document before an unknown cold read. */
async function searchSource(canvasId: string, frame: Frame, remaining: number, streaming: boolean) {
  if (frame.canvasId !== canvasId) return { reason: 'unavailable' }
  if (streaming) return { reason: 'streaming' }
  const cold = !htmlLoaded(frame)
  if (cold) {
    const length = filedOutline(frame)?.length
    if (length === 0) return { html: '' }
    if (length !== undefined && length > MAX_PARSE_HERE) return { reason: 'too large' }
    if ((length ?? MAX_PARSE_HERE) > remaining) return
    await store.loadPages(canvasId, [], [frame.id])
    if (!htmlLoaded(frame)) return { reason: 'unavailable' }
  }
  // An expansion can exceed its stored length. Check before a deferred getter and again
  // before parsing. A cold read that exceeded the cap ends this batch.
  const length = loadedHtmlLength(frame)
  if (length > MAX_PARSE_HERE) return { reason: 'too large', stop: cold }
  if (length > remaining) return
  const html = frame.html
  if (html.length > MAX_PARSE_HERE) return { reason: 'too large', stop: cold }
  if (html.length > remaining) return
  if (html.includes(TONDO_ATTR.lostUse)) return { reason: 'missing component' }
  return { html }
}

function stillUpdating(canvas: Canvas) {
  // The last frame leaves the queue while its worker is still running.
  return (
    pendingFrames(canvas.id) > 0 ||
    !!canvas.components?.some(({ id }) => isPending(canvas.id, 'propagate', id) || isPending(canvas.id, 'detach', id))
  )
}

/** Both callers hold the canvas index and have checked access. Only a text search needs documents.
 *  Advance past examined candidates, including misses, so a sparse search never rereads a prefix. */
export async function listResidentFrames(canvas: Canvas, input: FrameListInput) {
  // A cold actor's current membership can differ from its saved rows.
  if (canvas.frameStore === 'actor' && (await store.loadPages(canvas.id, [])) !== canvas)
    throw new RetryLaterError('The canvas changed. Restart the search.')
  const page = candidates(canvas, input)
  const { text } = input
  if (!text) return { frames: page.frames.map(({ summary }) => summary), next_offset: page.next_offset }

  const ids = page.frames.map(({ summary }) => summary.id)
  const release = store.hold(canvas.id, { pages: [], frames: ids })
  try {
    const streams = canvas.frameStore === 'actor' ? await readActorStreams(canvas.id, ids) : undefined
    const pages = new Map(canvasPages(canvas).map(({ id, name }) => [id, name]))
    const frames = []
    const skipped = []
    let examined = 0
    let remaining = SEARCH_CHARS
    let started = performance.now()
    for (const { frame, summary } of page.frames) {
      if (performance.now() - started > 8) {
        await nextTurn()
        started = performance.now()
      }
      const { id, pageId } = summary
      const source = await searchSource(
        canvas.id,
        frame,
        remaining,
        isFrameMidStream(id) || !!streams?.streaming.includes(id),
      )
      if (!source) break
      if (source.html === undefined) {
        skipped.push({ id, reason: source.reason })
      } else if (source.html) {
        remaining -= source.html.length
        const evidence = searchFrameText(source.html, text)
        if (evidence.matches.length) frames.push({ ...summary, pageName: pages.get(pageId), ...evidence })
      }
      examined++
      if (source.stop || !remaining) break
    }

    // A move, removal or change in membership during a load must not silently shift the cursor.
    const current = candidates(canvas, input)
    if (
      store.getCanvas(canvas.id) !== canvas ||
      (streams && streams.revision !== appliedRevision(canvas.id)) ||
      current.next_offset !== page.next_offset ||
      current.frames.length !== page.frames.length ||
      current.frames.some(({ frame, summary }, index) => {
        const before = page.frames[index]!
        return (
          before.frame !== frame ||
          before.updatedAt !== frame.updatedAt ||
          before.rendered !== frame.rendered ||
          before.summary.name !== summary.name ||
          before.summary.number !== summary.number ||
          before.summary.pageId !== summary.pageId
        )
      })
    )
      throw new RetryLaterError('The frame list changed. Restart the search.')

    const next_offset = examined < ids.length ? (input.offset ?? 0) + examined : page.next_offset
    const settling = stillUpdating(canvas)
    const incomplete = next_offset !== null || skipped.length > 0 || settling || frames.some((frame) => frame.truncated)
    return {
      frames,
      next_offset,
      scanned: examined - skipped.length,
      incomplete,
      skipped,
      ...(settling ? { settling } : {}),
    }
  } finally {
    release()
  }
}
