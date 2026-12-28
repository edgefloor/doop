import type { CanvasPageInfo, Frame } from '../../shared/types'

export interface PageDestination {
  page: CanvasPageInfo
  position: number
  count: number
  preview: string[]
}

function fold(name: string) {
  return name.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
}

export function pageDestinations(
  pages: readonly CanvasPageInfo[],
  frames: readonly Pick<Frame, 'id' | 'name' | 'pageId'>[],
  query: string,
): PageDestination[] {
  const first = pages[0]
  if (!first) return []

  const byPage = new Map(pages.map((page) => [page.id, { count: 0, names: new Map<string, string>() }]))
  const frequency = new Map<string, number>()
  for (const frame of frames) {
    const group = byPage.get(frame.pageId ?? first.id)
    if (!group) continue
    group.count++
    const key = fold(frame.name)
    if (!key || group.names.has(key)) continue
    group.names.set(key, frame.name)
    frequency.set(key, (frequency.get(key) ?? 0) + 1)
  }

  const words = fold(query).split(/\s+/).filter(Boolean)
  const results: PageDestination[] = []
  for (const [index, page] of pages.entries()) {
    const { count, names } = byPage.get(page.id)!
    const title = fold(page.name)
    // All words left over from the page title must occur in the same frame.
    const remaining = words.filter((word) => !title.includes(word))
    const candidates = [...names].sort(([a], [b]) => frequency.get(a)! - frequency.get(b)!)
    const terms = remaining.length ? remaining : words
    const match = candidates.findIndex(([key]) => terms.every((term) => key.includes(term)))
    if (remaining.length && match === -1) continue
    if (match > 0) candidates.unshift(...candidates.splice(match, 1))

    const preview = candidates.slice(0, 2).map(([, name]) => name)
    results.push({ page, position: index + 1, count, preview })
  }
  return results
}
