import { describe, expect, it } from 'vitest'
import { canvasThreads, matchThread, openThreadCount, pageThreads, threadState } from '../src/lib/comments'
import { isComposingEnter } from '../src/lib/keys'
import type { ElementComment } from '../shared/types'

const frame = (id: string, pageId?: string) => ({
  id,
  canvasId: 'c',
  name: id,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  html: '',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Ada',
  ...(pageId ? { pageId } : {}),
})
const canvas = {
  id: 'c',
  name: 'c',
  pages: [
    { id: 'p1', name: 'Page 1' },
    { id: 'p2', name: 'Page 2' },
  ],
  frames: [frame('legacy'), frame('hero', 'p1'), frame('pricing', 'p2')],
}

function comment(id: string, frameId: string, at: number, extra: Partial<ElementComment> = {}): ElementComment {
  return { id, canvasId: 'c', frameId, elementId: 'h1h1h1', snippet: '', from: 'Ada', text: id, at, ...extra }
}

/* a comment pinned to a point on the canvas: a page and world coordinates, no frame */
function canvasComment(id: string, pageId: string, at: number, extra: Partial<ElementComment> = {}): ElementComment {
  return { id, canvasId: 'c', pageId, x: 10, y: 20, snippet: '', from: 'Ada', text: id, at, ...extra }
}

/* the store keeps comments newest first */
const comments: ElementComment[] = [
  comment('reply-late', 'hero', 50, { parentId: 'root-a' }),
  comment('root-c', 'pricing', 40),
  comment('root-b', 'legacy', 30, { resolvedAt: 35, resolvedBy: 'Bob' }),
  comment('reply-early', 'hero', 20, { parentId: 'root-a' }),
  comment('orphan', 'hero', 15, { parentId: 'gone' }),
  comment('root-a', 'hero', 10),
]

describe('canvasThreads', () => {
  it('orders pins and frame threads across pages by latest activity, including resolved roots', () => {
    const mixed = [canvasComment('pin', 'p2', 45), ...comments]
    const threads = canvasThreads(mixed, canvas)
    expect(threads.map((t) => [t.root.id, t.page.name])).toEqual([
      ['root-a', 'Page 1'],
      ['pin', 'Page 2'],
      ['root-c', 'Page 2'],
      ['root-b', 'Page 1'],
    ])
    expect(canvasThreads(mixed, null)).toEqual([])
  })

  it('follows a moved frame and skips missing frames and pages in both lists and badges', () => {
    const moved = { ...canvas, frames: [frame('hero', 'p2'), frame('pricing', 'gone')] }
    const pins = [
      canvasComment('deleted-page', 'gone', 60),
      canvasComment('other-canvas', 'p2', 75, { canvasId: 'other' }),
      comment('other-reply', 'hero', 80, { canvasId: 'other', parentId: 'root-a' }),
      comment('deleted-frame', 'absent', 55, { pageId: 'p1', x: 1, y: 1 }),
      ...comments,
    ]
    const threads = canvasThreads(pins, moved)
    expect(threads.map((t) => t.root.id)).toEqual(['root-a'])
    expect(threads[0]?.page).toBe(moved.pages[1])
    expect(threads[0]?.lastAt).toBe(50)
    expect(pageThreads(pins, moved, 'p1')).toEqual([])
    expect(pageThreads(pins, moved, 'p2')).toEqual(threads)
    expect(openThreadCount(pins, moved, 'p1')).toBe(0)
    expect(openThreadCount(pins, moved, 'p2')).toBe(1)
    expect(openThreadCount(pins, moved, 'gone')).toBe(0)
  })

  it('assigns legacy frames and canvas pins to the implicit first page', () => {
    const legacy = { id: 'c', frames: [frame('legacy')] }
    const pins = [canvasComment('pin', 'c:page1', 50), ...comments]
    expect(canvasThreads(pins, legacy).map((t) => [t.root.id, t.page.id])).toEqual([
      ['pin', 'c:page1'],
      ['root-b', 'c:page1'],
    ])
    expect(openThreadCount(pins, legacy, null)).toBe(1)
  })
})

describe('matchThread', () => {
  const root = comment('root', 'hero', 10, { from: 'María', text: 'Check the café layout' })
  const early = comment('early', 'hero', 20, { parentId: root.id, from: 'Doop', authorKind: 'agent', text: 'Try red' })
  const later = comment('later', 'hero', 30, { parentId: root.id, text: 'Try blue for the layout' })
  const last = comment('last', 'hero', 40, { parentId: root.id, text: 'Done' })
  const thread = canvasThreads([last, early, later, root], canvas)[0]!

  it('prefers the root for blank, location, author and message matches, even when a reply also matches', () => {
    for (const query of ['  ', 'PAGE 1', 'Hero', '  MARIA ', 'cafe', 'cafe\u0301', 'layout']) {
      expect(matchThread(thread, query)).toBe(root)
    }
  })

  it('finds the newest matching reply by text or displayed author without reordering replies', () => {
    expect(matchThread(thread, '  tRy ')).toBe(later)
    expect(matchThread(thread, 'orbit')).toBe(early)
    expect(matchThread(thread, 'Doop')).toBeUndefined()
    expect(matchThread(thread, '.*')).toBeUndefined()
    expect(thread.replies).toEqual([early, later, last])
  })
})

describe('pageThreads', () => {
  it('groups replies under their root, oldest first, and drops orphans', () => {
    const threads = pageThreads(comments, canvas, 'p1')
    const a = threads.find((t) => t.root.id === 'root-a')
    expect(a?.replies.map((r) => r.id)).toEqual(['reply-early', 'reply-late'])
    expect(a?.frame?.name).toBe('hero')
    expect(threads.some((t) => t.root.id === 'orphan')).toBe(false)
  })

  it('keeps to the page in view, counting frames without a pageId as the first page', () => {
    expect(pageThreads(comments, canvas, 'p1').map((t) => t.root.id)).toEqual(['root-a', 'root-b'])
    expect(pageThreads(comments, canvas, 'p2').map((t) => t.root.id)).toEqual(['root-c'])
    expect(pageThreads(comments, canvas, null).map((t) => t.root.id)).toEqual(['root-a', 'root-b'])
    expect(pageThreads(comments, null, 'p1')).toEqual([])
  })

  it('orders threads by their latest activity and reads resolution off the root', () => {
    const [first, second] = pageThreads(comments, canvas, 'p1')
    expect(first?.lastAt).toBe(50)
    expect(second?.lastAt).toBe(30)
    expect(threadState(first!)).toBe('open')
    expect(threadState(second!)).toBe('resolved')
  })
})

describe('isComposingEnter', () => {
  /* the panel's reply field sends on Enter, except the Enter that confirms
     an IME composition — that one is still choosing characters */
  it('lets a plain Enter send and holds a composition Enter back', () => {
    expect(isComposingEnter({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false } })).toBe(false)
    expect(isComposingEnter({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true)
    /* Safari: composition already ended, only the keyCode gives it away */
    expect(isComposingEnter({ key: 'Enter', keyCode: 229, nativeEvent: { isComposing: false } })).toBe(true)
    expect(isComposingEnter({ key: 'a', keyCode: 229, nativeEvent: { isComposing: true } })).toBe(false)
  })
})

describe('openThreadCount', () => {
  it('counts only unresolved roots on the page', () => {
    expect(openThreadCount(comments, canvas, 'p1')).toBe(1)
    expect(openThreadCount(comments, canvas, 'p2')).toBe(1)
    expect(openThreadCount([], canvas, 'p1')).toBe(0)
  })
})

describe('comments pinned to the canvas', () => {
  const mixed: ElementComment[] = [
    canvasComment('pin-reply', 'p2', 70, { parentId: 'pin-b' }),
    canvasComment('pin-b', 'p2', 60),
    canvasComment('pin-a', 'p1', 45),
    ...comments,
  ]

  it('lists them on their page without a frame, replies folded under the root', () => {
    const p1 = pageThreads(mixed, canvas, 'p1')
    expect(p1.map((t) => t.root.id)).toEqual(['root-a', 'pin-a', 'root-b'])
    expect(p1.find((t) => t.root.id === 'pin-a')?.frame).toBeUndefined()
    const p2 = pageThreads(mixed, canvas, 'p2')
    expect(p2.map((t) => t.root.id)).toEqual(['pin-b', 'root-c'])
    expect(p2[0]?.replies.map((r) => r.id)).toEqual(['pin-reply'])
    expect(p2[0]?.lastAt).toBe(70)
  })

  it('counts them in the open badge', () => {
    expect(openThreadCount(mixed, canvas)).toBe(4)
    expect(openThreadCount(mixed, canvas, 'p1')).toBe(2)
    expect(openThreadCount(mixed, canvas, 'p2')).toBe(2)
    expect(openThreadCount([canvasComment('done', 'p1', 1, { resolvedAt: 2 })], canvas, 'p1')).toBe(0)
  })
})
