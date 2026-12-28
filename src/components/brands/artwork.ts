import type { BrandDecisions, BrandTokenChange } from '../../../shared/brands'
import { stableJson } from '../../../shared/components'
import { sharedDependencies, type FrameResources } from '../../../shared/frameCompose'
import type { Frame } from '../../../shared/types'

/** Only show a comparison if the canvas read still matches the reviewed values. */
export function artworkFrames(frames: Frame[], resources: FrameResources, changes: BrandTokenChange[]) {
  const tokens = new Map(resources.tokens.map((token) => [token.name, token]))
  for (const { name, current } of changes) {
    const actual = tokens.get(name)
    if (
      actual?.type !== current?.type ||
      actual?.value !== current?.value ||
      stableJson(actual?.themes ?? {}) !== stableJson(current?.themes ?? {})
    )
      return null
  }

  // Include component styles and aliases, even a missing target the kit will add.
  // Prefer changes visible before the reviewer resolves any local differences.
  const byName = new Map(changes.map((change) => [change.name, change]))
  return frames
    .flatMap((frame) => {
      if (frame.demo || !frame.html || frame.width <= 0 || frame.height <= 0) return []
      const { tokens: names } = sharedDependencies(frame.html, resources)
      let total = 0
      let automatic = 0
      for (const name of names) {
        const change = byName.get(name)
        if (!change) continue
        total++
        if (!change.local) automatic++
      }
      return total ? [{ frame, automatic, total }] : []
    })
    .sort(
      (a, b) => Number(!!a.frame.hidden) - Number(!!b.frame.hidden) || b.automatic - a.automatic || b.total - a.total,
    )
    .map(({ frame }) => frame)
}

export function reviewedResources(
  resources: FrameResources,
  changes: BrandTokenChange[],
  decisions: BrandDecisions,
): FrameResources {
  const tokens = new Map(resources.tokens.map((token) => [token.name, token]))
  const themes = new Set(resources.themes)
  let order = Math.max(0, ...resources.tokens.map((token) => token.order))
  for (const { name, incoming, local } of changes) {
    if (local && decisions[name] !== 'replace') continue
    if (!incoming) {
      tokens.delete(name)
      continue
    }
    const current = tokens.get(name)
    tokens.set(name, {
      ...incoming,
      order: current?.order ?? ++order,
      updatedAt: current?.updatedAt ?? 0,
      updatedBy: current?.updatedBy ?? '',
    })
    for (const theme of Object.keys(incoming.themes ?? {})) themes.add(theme)
  }
  return { ...resources, tokens: [...tokens.values()], themes: [...themes] }
}
