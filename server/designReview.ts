import sharp from 'sharp'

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
  if (flat.length) hints.push(`${flat.map((n) => '#' + n).join(', ')} appear uniform at thumbnail size.`)
  if (similar.length) hints.push(`${similar.join(', ')} look nearly identical at thumbnail size.`)
  return hints
}
