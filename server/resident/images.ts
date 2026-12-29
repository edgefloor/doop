import { reviewSignals } from '../designReview.ts'
import { stampRender } from '../frameCompose.ts'
import { RetryLaterError } from '../retryLater.ts'
import sharp from 'sharp'
import { composeContactSheet, MAX_PREVIEWS } from '../frameContactSheet.ts'
import { renderStamp, stampCurrent, type RenderStamp } from '../styleVersion.ts'
import { store } from '../store.ts'
import { AD_REVIEW, DESIGN_REVIEW } from './prompts.ts'
import type Anthropic from '@anthropic-ai/sdk'
import { frameScreenshot } from '../previews.ts'
import { designPx } from '../renderLimits.ts'
import type { ComponentDef } from '../../shared/components.ts'
import { renderPreview } from '../componentPreview.ts'
import type { Frame } from '../../shared/types.ts'

const MAX_SHOT_HEIGHT = 4000

type ImageBlocks = NonNullable<Exclude<Anthropic.ToolResultBlockParam['content'], string>>

/** How the resident takes a picture of a component preview of this size: at most 7000px wide,
 *  the top MAX_SHOT_HEIGHT, and a JPEG once it is big. */
function shotOf(size: { width: number; height: number }) {
  const scale = Math.min(1, 7000 / size.width)
  const big = Math.max(size.width, Math.min(size.height, MAX_SHOT_HEIGHT)) * scale > 2000
  return { scale, big, opts: { maxHeight: MAX_SHOT_HEIGHT, ...(big ? { type: 'jpeg' as const, quality: 80 } : {}) } }
}

function imageBlocks(image: Buffer, jpeg: boolean, note: string): ImageBlocks {
  return [
    {
      type: 'image',
      source: { type: 'base64', media_type: jpeg ? 'image/jpeg' : 'image/png', data: image.toString('base64') },
    },
    ...(note ? [{ type: 'text' as const, text: note }] : []),
  ]
}

export interface DesignProof {
  shown: boolean
  stamp: RenderStamp
  input: Buffer
  width: number
  height: number
}

/** Use only the designs in this run. A stale, removed or superseded preview must not
 * be compared as current work. Never render again just to create the comparison. */
export async function compareDesigns(
  canvasId: string,
  proofs: Map<string, DesignProof>,
  verified: Set<string>,
  campaign: boolean,
): Promise<ImageBlocks> {
  const tiles = []
  const labels = []
  let number = 0
  for (const frame of store.getCanvas(canvasId)?.frames ?? []) {
    if (frame.demo) continue
    number++
    const proof = proofs.get(frame.id)
    if (!proof || !verified.has(frame.id) || !stampCurrent(frame, proof.stamp)) continue
    labels.push(`#${number} (${frame.id})`)
    tiles.push({ ...proof, number })
  }
  if (!tiles.length) return []
  const review = campaign ? AD_REVIEW : DESIGN_REVIEW
  // Both operations use the existing bounded thumbnails. A compositor
  // failure still leaves the original screenshots available for review.
  const [hints, sheet] = await Promise.all([
    reviewSignals(tiles).catch(() => []),
    tiles.length > 1 ? composeContactSheet(tiles).catch(() => undefined) : undefined,
  ])
  const note = [`${campaign ? 'Feed review' : 'Design review'} of ${labels.join(', ')}. ${review}`, ...hints].join('\n')
  if (tiles.length === 1)
    return !campaign || tiles[0]!.shown ? [{ type: 'text', text: note }] : imageBlocks(tiles[0]!.input, true, note)
  return sheet ? imageBlocks(sheet, true, note) : [{ type: 'text', text: note }]
}

/** Keep the entire composition, including the footer, within the image budget.
 * The device scale changes, leaving the design viewport and its breakpoints intact. */
export async function frameImageBlocks(
  f: Frame,
  {
    feedPreview,
    designProofs,
    ...options
  }: { designProofs?: Map<string, DesignProof>; finishAnimations?: boolean; delayMs?: number; feedPreview?: boolean },
): Promise<ImageBlocks> {
  const width = designPx(f.width)
  const height = designPx(f.height)
  const scale = Math.min(1, 7000 / width, MAX_SHOT_HEIGHT / height)
  const tracked = !!store.getFrame(f.id)
  const stamp = stampRender(renderStamp(f), f)
  const image = await frameScreenshot(f, scale, options)
  const note =
    scale < 1
      ? `Full ${width}×${height}px frame scaled down. Use inspect_frame for exact geometry, clipping and small text.`
      : ''
  const blocks = imageBlocks(image, true, note)
  const shown = !!feedPreview && width * scale > 360
  let proof: DesignProof | undefined
  if (designProofs || shown) {
    const { data, info } = await sharp(image)
      .resize({ width: 360, height: 720, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer({ resolveWithObject: true })
    if (designProofs) proof = { shown, stamp, input: data, width: info.width, height: info.height }
    if (shown)
      blocks.push(
        ...imageBlocks(
          data,
          true,
          'Feed preview (up to 360px wide). Check the focal point and legibility at a glance.',
        ),
      )
  }
  const current = store.getFrame(f.id)
  if (tracked && (!current || !stampCurrent(current, stamp)))
    throw new RetryLaterError('The design changed during capture. Check the latest render with screenshot_frame.')
  if (designProofs && proof) {
    if (!designProofs.has(f.id) && designProofs.size >= MAX_PREVIEWS)
      designProofs.delete(designProofs.keys().next().value!)
    designProofs.set(f.id, proof)
  }
  return blocks
}

/** A component's preview sheet, its picture taken as `shotOf` would take one of the
 *  size it lays out at. */
export async function previewImageBlocks(canvasId: string, def: ComponentDef, combos: Record<string, string>[]) {
  const { image, choice, note } = await renderPreview(canvasId, def, combos, shotOf)
  return imageBlocks(image, choice.big, note && `Note: ${note}`)
}
