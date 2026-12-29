import sharp, { type Sharp } from 'sharp'
import { exportPixelSize, MAX_RENDER_PIXELS } from '../shared/exportScale.ts'
import { frameExportSize } from '../shared/frameRotation.ts'
import type { Frame } from '../shared/types.ts'

/** Rotate the completed screenshot so that CSS viewport units, fixed
 * positioning and media queries still use the original design dimensions.
 * Callers request PNG from Chromium and encode JPEG only once, at the end. */
export async function orientFrameImage(
  input: Buffer,
  frame: Frame,
  scale: number,
  format: 'png' | 'jpg' = 'png',
  quality = 90,
): Promise<Buffer> {
  if (!frame.rotation) return input
  const size = frameExportSize(frame)
  // The frame can change between fitting the request and loading its HTML.
  if (size.width * size.height * scale * scale > MAX_RENDER_PIXELS + 1)
    throw new Error('Rotated image exceeds the render budget')
  const target = exportPixelSize(size, scale)
  const background = format === 'jpg' ? '#fff' : '#00000000'
  const rotated = sharp(input).rotate(frame.rotation, { background })
  const encode = (image: Sharp) => (format === 'jpg' ? image.jpeg({ quality: Math.round(quality) }) : image.png())
  if (frame.rotation % 90 === 0) return encode(rotated).toBuffer()

  // libvips rounds in device pixels. The editor rounds the design box
  // outward first, then applies density. Centre the pixels without rescaling.
  const { data, info } = await rotated.png().toBuffer({ resolveWithObject: true })
  const dx = target.width - info.width
  const dy = target.height - info.height
  if (!dx && !dy && format === 'png') return data
  const result = sharp(data)
  if (dx < 0 || dy < 0)
    result.extract({
      left: Math.max(0, Math.floor(-dx / 2)),
      top: Math.max(0, Math.floor(-dy / 2)),
      width: Math.min(target.width, info.width),
      height: Math.min(target.height, info.height),
    })
  if (dx > 0 || dy > 0)
    result.extend({
      left: Math.max(0, Math.floor(dx / 2)),
      right: Math.max(0, Math.ceil(dx / 2)),
      top: Math.max(0, Math.floor(dy / 2)),
      bottom: Math.max(0, Math.ceil(dy / 2)),
      background,
    })
  return encode(result).toBuffer()
}
