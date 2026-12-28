import { useMemo } from 'react'
import type { CanvasPageInfo, ClientCanvas, ElementComment, Frame } from '../../shared/types'
import { canvasPages, framePageId } from '../../shared/pages'
import { isCanvasComment } from '../../shared/comments'
import { commentAuthor } from './roleDisplayName'
import { useStore, type State } from './store'

type ThreadCanvas = Pick<ClientCanvas, 'id' | 'pages' | 'frames'>

/** One comment thread: its root pin plus the replies under it. */
export interface CommentThreadGroup {
  root: ElementComment
  /** oldest → newest */
  replies: ElementComment[]
  /** the current page of the frame or canvas pin */
  page: CanvasPageInfo
  /** the frame the thread is pinned to; absent when it is pinned to the canvas */
  frame?: Frame
  /** when the thread last moved: the newest reply, or the root itself */
  lastAt: number
}

type ThreadState = 'open' | 'resolved'

export function threadState(thread: Pick<CommentThreadGroup, 'root'>): ThreadState {
  return thread.root.resolvedAt ? 'resolved' : 'open'
}

/* The store holds a bounded history. Skip replies whose root has fallen
 * out of it and show the remaining threads newest activity first. */
export function canvasThreads(comments: ElementComment[], canvas: ThreadCanvas | null): CommentThreadGroup[] {
  if (!canvas || !comments.length) return []
  const pages = new Map(canvasPages(canvas).map((page) => [page.id, page]))
  const frames = new Map(canvas.frames.map((frame) => [frame.id, frame]))
  const replies = new Map<string, ElementComment[]>()
  for (const c of comments) {
    if (c.canvasId !== canvas.id || !c.parentId) continue
    const list = replies.get(c.parentId) ?? []
    list.push(c)
    replies.set(c.parentId, list)
  }
  const threads: CommentThreadGroup[] = []
  for (const root of comments) {
    if (root.canvasId !== canvas.id || root.parentId) continue
    const frame = root.frameId ? frames.get(root.frameId) : undefined
    const page = frame ? pages.get(framePageId(canvas, frame)) : isCanvasComment(root) && pages.get(root.pageId)
    if (!page) continue
    const own = (replies.get(root.id) ?? []).sort((a, b) => a.at - b.at)
    threads.push({ root, page, replies: own, ...(frame ? { frame } : {}), lastAt: own.at(-1)?.at ?? root.at })
  }
  return threads.sort((a, b) => b.lastAt - a.lastAt)
}

export function pageThreads(
  comments: ElementComment[],
  canvas: ThreadCanvas | null,
  pageId: string | null,
): CommentThreadGroup[] {
  if (!canvas) return []
  const page = pageId ?? canvasPages(canvas)[0]!.id
  return canvasThreads(comments, canvas).filter((thread) => thread.page.id === page)
}

/** Fold Latin accents as in canvas search, keeping punctuation in the message literal. */
function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize()
}

/** Prefer the root for a match on the thread or its location. Otherwise
 *  return the newest matching reply so the panel can preview it. */
export function matchThread(thread: CommentThreadGroup, query: string): ElementComment | undefined {
  const needle = fold(query.trim())
  if (!needle) return thread.root
  const contains = (text: string) => fold(text).includes(needle)
  const matches = (comment: ElementComment) => contains(commentAuthor(comment)) || contains(comment.text)
  if (contains(thread.page.name) || (thread.frame && contains(thread.frame.name)) || matches(thread.root)) {
    return thread.root
  }
  for (let i = thread.replies.length - 1; i >= 0; i--) {
    const reply = thread.replies[i]!
    if (matches(reply)) return reply
  }
}

/** The badges count every page so feedback elsewhere is visible even
 *  when this page has no pins. Reuse the count across presence updates. */
export function openThreadCount(
  comments: ElementComment[],
  canvas: ThreadCanvas | null,
  pageId?: string | null,
): number {
  const threads = pageId === undefined ? canvasThreads(comments, canvas) : pageThreads(comments, canvas, pageId)
  return threads.filter((thread) => threadState(thread) === 'open').length
}

export function useOpenThreadCount(): number {
  const select = useMemo(() => {
    let previous: ThreadCanvas | null = null
    let history: ElementComment[] | undefined
    let count = 0
    return ({ comments, canvas }: State) => {
      if (history !== comments || previous !== canvas) {
        history = comments
        previous = canvas
        count = openThreadCount(comments, canvas)
      }
      return count
    }
  }, [])
  return useStore(select)
}
