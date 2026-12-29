import sharp from 'sharp'

// The same checks reach a connected tool client and Orbit. Keep these short
// enough for the MCP handshake, including the hosted source attribution.
export const DESIGN_BRIEF = `For original work, identify the audience, task and a distinctive source detail. Choose the focal point, type hierarchy and image treatment before drawing. Let the product, data or story shape the layout. Preserve exact references and the scope of small edits.`

export const RENDER_REVIEW = `Check the rendered hierarchy, next action, type, spacing, contrast and image crops at viewing size. For flows, follow one task through its states. For pages and decks, check how the claim leads to evidence. Compare alternatives for distinct ideas. Fix confirmed issues in scope and recheck.`

interface Tile {
  number: number
  input: Buffer
  width: number
  height: number
}

// Compare small samples from the images already shown to the model. This
// flags candidates for inspection, never a quality score or a forced edit.
export async function reviewSignals(tiles: Tile[]): Promise<string[]> {
  const samples = await Promise.all(
    tiles.map(async (tile) => {
      const pixels = await sharp(tile.input)
        .resize(32, 32, { fit: 'fill' })
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer()
      return { number: tile.number, ratio: tile.width / tile.height, pixels }
    }),
  )
  const similar: string[] = []
  const flat: number[] = []
  for (const [index, sample] of samples.entries()) {
    const { number, ratio, pixels } = sample
    if (pixels.every((value, i) => Math.abs(value - pixels[i % 3]!) <= 3)) flat.push(number)
    for (const other of samples.slice(0, index)) {
      if (Math.abs(other.ratio / ratio - 1) > 0.02) continue
      let changed = 0
      for (let i = 0; i < pixels.length; i += 3) {
        const delta = Math.max(
          Math.abs(pixels[i]! - other.pixels[i]!),
          Math.abs(pixels[i + 1]! - other.pixels[i + 1]!),
          Math.abs(pixels[i + 2]! - other.pixels[i + 2]!),
        )
        if (delta > 16) changed++
      }
      if (changed <= 0.05 * 32 * 32) {
        similar.push(`#${other.number} and #${number}`)
        break
      }
    }
  }
  const hints: string[] = []
  if (flat.length)
    hints.push(
      `${flat.map((n) => '#' + n).join(', ')} appear uniform at thumbnail size. Check for missing content or an unfinished animation.`,
    )
  if (similar.length)
    hints.push(
      `${similar.join(', ')} look nearly identical at thumbnail size. For distinct concepts, compare focal points and structure. Keep intentional repetitions and verify the intended state change.`,
    )
  return hints
}
