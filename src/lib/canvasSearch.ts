import type { CanvasMeta, WorkspaceSummary } from '../../shared/types'

/** Treat separators in project names as spaces. Keep symbols like + and # literal,
 * and don't turn a punctuation-only search into a request for every canvas. */
function fold(text: string) {
  const lower = text
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize()
  return lower.replace(/[\s._/·–—-]+/g, ' ').trim() || lower
}

/** A direct canvas invite can leave some or all of its location private. */
export function canvasWorkspacePath(canvas: CanvasMeta, workspace: string) {
  return [workspace, ...(canvas.folderPath ?? [])].join(' / ')
}

/** Index only the dashboard's visible list. Names and locations are folded once
 * per list change, not on every keystroke or arrow press. */
export function indexCanvases(canvases: CanvasMeta[], workspaces: Pick<WorkspaceSummary, 'id' | 'name'>[]) {
  const spaces = new Map(workspaces.map((w) => [w.id, w.name]))
  const seen = new Map<string, { duplicate: boolean }>()
  return canvases.map((canvas) => {
    const workspace = canvas.workspaceId ? spaces.get(canvas.workspaceId) : undefined
    const owner = canvas.people?.find((person) => person.id === canvas.ownerId)?.name
    const title = fold(canvas.name)
    const context = fold([workspace, ...(canvas.folderPath ?? []), owner].filter(Boolean).join(' '))
    const key = title + '\n' + context
    const previous = seen.get(key)
    const item = { canvas, workspace, owner, title, context, duplicate: !!previous }
    if (previous) previous.duplicate = true
    seen.set(key, item)
    return item
  })
}

export type CanvasHit = ReturnType<typeof indexCanvases>[number]

/** Buckets retain the caller's order within each match quality.
 * Pasting a link only looks up an exact accessible id, never opens a URL. */
export function searchCanvases(index: CanvasHit[], query: string) {
  const raw = query.trim()
  if (!raw) return index
  const link = /^(?:https?:\/\/[^/]+)?\/c\/([\w-]+)\/?(?:[?#].*)?$/i.exec(raw)
  if (link) return index.filter(({ canvas }) => canvas.id === link[1])

  const phrase = fold(raw)
  if (/^[._/·–—-]+$/.test(phrase)) return index.filter(({ canvas }) => canvas.name.includes(phrase))
  const words = phrase.split(' ')
  const exact: CanvasHit[] = []
  const prefix: CanvasHit[] = []
  const contains: CanvasHit[] = []
  const unordered: CanvasHit[] = []
  const qualified: CanvasHit[] = []
  const mixed: CanvasHit[] = []
  const contextOnly: CanvasHit[] = []
  for (const hit of index) {
    const { canvas, title, context } = hit
    if (canvas.id === raw || (hit.duplicate && '#' + canvas.id.slice(-5) === raw) || title === phrase) exact.push(hit)
    else if (title.startsWith(phrase)) prefix.push(hit)
    else if (title.includes(phrase)) contains.push(hit)
    else if (words.every((word) => title.includes(word))) unordered.push(hit)
    else if (words.every((word) => title.includes(word) || context.includes(word))) {
      if (title && (' ' + phrase + ' ').includes(' ' + title + ' ')) qualified.push(hit)
      else if (words.some((word) => title.includes(word))) mixed.push(hit)
      else contextOnly.push(hit)
    }
  }
  return exact.concat(prefix, contains, unordered, qualified, mixed, contextOnly)
}
