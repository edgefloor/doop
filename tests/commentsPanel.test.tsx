// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Canvas, ElementComment } from '../shared/types'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: { id: 'me' } } }) } }))
vi.mock('../src/components/TeamAllowance', () => ({ isResidentLimit: () => false }))

const { CommentsPanel } = await import('../src/components/CommentsPanel')
const { useStore } = await import('../src/lib/store')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  useStore.setState({
    openCommentThreadId: null,
    commentReplyDrafts: {},
    commentFilters: useStore.getInitialState().commentFilters,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it.each(['frame', 'canvas'])('reads resolved %s replies in chronological order', (anchor) => {
  const comment: ElementComment = {
    id: 'root',
    canvasId: 'c',
    from: 'Ada',
    text: 'Review the heading',
    at: 1,
    snippet: '',
    resolvedAt: 100,
    resolvedBy: 'Bob',
    ...(anchor === 'frame' ? { frameId: 'f' } : { pageId: 'p', x: 10, y: 20 }),
  }
  useStore.setState({
    canvas: {
      id: 'c',
      role: 'view',
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'f', pageId: 'p', name: 'Hero' }],
    } as Canvas,
    activePageId: 'p',
    comments: [
      { ...comment, id: 'late', parentId: 'root', from: 'Bob', text: 'Done\nReady to ship', at: 3 },
      comment,
      { ...comment, id: 'early', parentId: 'root', from: 'Ada', text: 'Please make it larger', at: 2 },
    ],
  })
  act(() => root.render(<CommentsPanel />))
  const resolved = [...container.querySelectorAll('button')].find((el) => el.textContent?.startsWith('Resolved'))!
  act(() => resolved.click())
  expect(container.textContent).toContain('Review the heading')
  const expand = container.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')!
  expect(expand.textContent).toContain('2 replies')
  expect(expand.getAttribute('aria-expanded')).toBe('false')
  act(() => expand.click())
  expect(expand.getAttribute('aria-expanded')).toBe('true')
  const replies = [...container.querySelectorAll('ol[aria-label="Resolved replies"] li')]
  expect(replies.map((el) => el.querySelector('p')?.textContent)).toEqual([
    'Please make it larger',
    'Done\nReady to ship',
  ])
  expect(replies[0]?.textContent).toContain('Ada')
  expect(replies[1]?.textContent).toContain('Bob')
  expect(container.querySelector('textarea')).toBeNull()
})

it('picks a person to @mention from the reply field and highlights mentions', async () => {
  const { api } = await import('../src/lib/api')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([
    { id: 'u1', name: 'Ada Lovelace' },
    { id: 'u2', name: 'Bob' },
  ])
  useStore.setState({
    canvas: {
      id: 'c2',
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'f', pageId: 'p', name: 'Hero' }],
    } as Canvas,
    activePageId: 'p',
    comments: [{ id: 'k', canvasId: 'c2', frameId: 'f', from: 'Bob', text: 'Ping @Ada Lovelace', at: 1, snippet: '' }],
  })
  await act(async () => root.render(<CommentsPanel />))
  const mention = [...container.querySelectorAll('span.text-brand')].map((el) => el.textContent)
  expect(mention).toContain('@Ada Lovelace')

  const input = container.querySelector('textarea')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    input.focus()
    setValue.call(input, 'thanks @ad')
    input.setSelectionRange(10, 10)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const options = [...container.querySelectorAll('[role="option"]')].map((el) => el.textContent)
  expect(options[0]).toContain('Ada Lovelace')
  expect(options.some((o) => o?.includes('Bob'))).toBe(false)
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(input.value).toBe('thanks @Ada Lovelace ')
  expect(container.querySelector('[role="listbox"]')).toBeNull()
})

it('offers a comment-only visitor people, not agents, and closes the list on blur', async () => {
  const { api } = await import('../src/lib/api')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([{ id: 'u1', name: 'Dora' }])
  useStore.setState({
    canvas: {
      id: 'c3',
      role: 'comment',
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'f', pageId: 'p', name: 'Hero' }],
    } as Canvas,
    activePageId: 'p',
    comments: [{ id: 'k', canvasId: 'c3', frameId: 'f', from: 'Bob', text: 'Hi', at: 1, snippet: '' }],
  })
  await act(async () => root.render(<CommentsPanel />))
  const input = container.querySelector('textarea')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    input.focus()
    setValue.call(input, '@d')
    input.setSelectionRange(2, 2)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const options = [...container.querySelectorAll('[role="option"]')].map((el) => el.textContent)
  expect(options).toEqual(['DODora'])
  expect(input.getAttribute('aria-activedescendant')).toBeTruthy()
  act(() => input.blur())
  expect(container.querySelector('[role="listbox"]')).toBeNull()
})

it('sends only the latest pick of a shared name, and forgets picks once the reply is sent', async () => {
  const { api } = await import('../src/lib/api')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([
    { id: 's1', name: 'Sam' },
    { id: 's2', name: 'Sam' },
  ])
  const reply = vi.spyOn(api, 'replyComment').mockResolvedValue(undefined as never)
  useStore.setState({
    canvas: {
      id: 'c4',
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'f', pageId: 'p', name: 'Hero' }],
    } as Canvas,
    activePageId: 'p',
    comments: [{ id: 'k', canvasId: 'c4', frameId: 'f', from: 'Bob', text: 'Hi', at: 1, snippet: '' }],
  })
  await act(async () => root.render(<CommentsPanel />))
  const input = container.querySelector('textarea')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  const type = (text: string) =>
    act(() => {
      input.focus()
      setValue.call(input, text)
      input.setSelectionRange(text.length, text.length)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const key = (k: string) =>
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
    })
  /* a pick puts the caret back on the next animation frame */
  const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))

  type('@sa')
  key('Enter') // the first Sam
  await nextFrame()
  type('@sa')
  key('ArrowDown')
  key('Enter') // the second Sam, in place of the first
  await nextFrame()
  expect(input.value).toBe('@Sam ')
  key('Enter')
  expect(reply).toHaveBeenLastCalledWith('k', expect.any(String), ['s2'])
  /* the mocked reply answers at once: let it finish, so the field (disabled while sending) takes input again */
  await act(async () => {})
  expect(input.disabled).toBe(false)

  type('@Sam again')
  key('Enter')
  expect(reply).toHaveBeenLastCalledWith('k', expect.any(String), [])
  await act(async () => {})
})

it('edits only my own messages, keeps rejected edits and cancels without losing my reply draft', async () => {
  const { api, ApiError } = await import('../src/lib/api')
  const { CommentThread } = await import('../src/components/CommentPopovers')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([])
  const note: ElementComment = {
    id: 'note',
    canvasId: 'edits',
    from: 'Me',
    fromUserId: 'me',
    text: '24px',
    at: 1,
    snippet: '',
  }
  const reply: ElementComment = {
    ...note,
    id: 'reply',
    parentId: note.id,
    authorKind: 'user',
    text: '@Ana hello',
    at: 2,
  }
  const bot: ElementComment = { ...reply, id: 'bot', authorKind: 'agent', from: 'Agent' }
  const other: ElementComment = { ...reply, id: 'other', fromUserId: 'them' }
  const edit = vi
    .spyOn(api, 'editComment')
    .mockRejectedValueOnce(new ApiError(409, '{"error":"mentions_changed"}'))
    .mockResolvedValue({ ...reply, text: '@Ana hi', editedAt: 5 })
  const onReply = vi.fn()
  useStore.setState({
    canvas: { id: 'edits', role: 'comment' } as Canvas,
    comments: [note, reply, bot, other],
    commentReplyDrafts: {},
  })
  const render = (message: ElementComment) =>
    root.render(
      <CommentThread thread={[note, message, bot, other]} onReply={onReply} onResolve={() => {}} onRetry={() => {}} />,
    )
  await act(async () => render(reply))
  const edits = () => container.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit comment"]')
  const field = () => container.querySelector('textarea')!
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  expect(edits()).toHaveLength(2)
  type('My draft')
  act(() => edits()[0]!.click())
  expect(field().value).toBe('24px')
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(edit).not.toHaveBeenCalled()
  expect(field().value).toBe('My draft')
  act(() => edits()[1]!.click())
  expect(field().value).toBe('@Ana hello')
  const save = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Save')!
  expect(save().disabled).toBe(true)
  type('  ')
  expect(save().disabled).toBe(true)
  type('hi')
  await act(async () => save().click())
  expect(container.querySelector('[role=alert]')?.textContent).toContain('mentions')
  expect(field().value).toBe('hi')
  type('@Ana hi')
  await act(async () => save().click())
  expect(edit).toHaveBeenLastCalledWith(reply, '@Ana hi')
  expect(onReply).not.toHaveBeenCalled()
  expect(field().value).toBe('My draft')
  act(() => render({ ...reply, text: '@Ana hi', editedAt: 5 }))
  expect(container.textContent).toContain('@Ana hi (edited)')
  const links = () => container.querySelectorAll('button[aria-label="Copy link to comment"]')
  expect(links()).toHaveLength(1)
  expect(links()[0]!.previousElementSibling?.textContent).toBe('Resolve')
  act(() => useStore.setState({ canvas: { id: 'edits', role: 'view' } as Canvas }))
  expect(edits()).toHaveLength(0)
  expect(links()).toHaveLength(1)
  expect(container.querySelector('textarea')).toBeNull()
})

it('restores a pinned reply and its chosen mention after remounting without sending twice', async () => {
  const { api } = await import('../src/lib/api')
  const { CommentThread } = await import('../src/components/CommentPopovers')
  const people = vi.spyOn(api, 'canvasPeople').mockResolvedValue([
    { id: 'sam-one', name: 'Sam' },
    { id: 'sam-two', name: 'Sam' },
  ])
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const onReply = vi.fn(() => pending)
  const scenario: ElementComment = { id: 'draft', canvasId: 'drafts', from: 'Ada', text: 'Draft', at: 1, snippet: '' }
  useStore.setState({
    canvas: { id: scenario.canvasId, role: 'comment' } as Canvas,
    comments: [scenario],
    commentReplyDrafts: {},
  })
  const thread = <CommentThread thread={[scenario]} onReply={onReply} onResolve={() => {}} onRetry={() => {}} />
  await act(async () => root.render(thread))
  const field = container.querySelector('textarea')!
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '@sa')
    field.setSelectionRange(3, 3)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const options = [...container.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options).toHaveLength(2)
  act(() => options[1]!.click())
  expect(field.value).toBe('@Sam ')
  act(() => root.render(null))
  await act(async () => root.render(thread))
  expect(container.querySelector('textarea')?.value).toBe('@Sam ')
  const button = (label: string) => [...container.querySelectorAll('button')].find((el) => el.textContent === label)!
  await act(async () => button('Reply').click())
  expect(onReply).toHaveBeenCalledWith('@Sam ', ['sam-two'])

  act(() => root.render(null))
  await act(async () => root.render(thread))
  expect(button('Posting…').disabled).toBe(true)
  await act(async () => finish())
  expect(container.querySelector('textarea')?.value).toBe('')
  expect(onReply).toHaveBeenCalledOnce()
  people.mockRestore()
})

it('keeps a failed reply for retry and preserves edits made during the retry', async () => {
  const { CommentThread } = await import('../src/components/CommentPopovers')
  const { api } = await import('../src/lib/api')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([])
  const note: ElementComment = { id: 'note', canvasId: 'retry', from: 'Ada', text: 'Ready?', at: 1, snippet: '' }
  useStore.setState({ canvas: { id: note.canvasId, role: 'comment' } as Canvas, comments: [note] })
  let finish!: () => void
  const retry = new Promise<void>((resolve) => {
    finish = resolve
  })
  const post = vi.fn().mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(retry)
  const thread = <CommentThread thread={[note]} onReply={post} onResolve={() => {}} onRetry={() => {}} />
  const field = () => container.querySelector('textarea')!
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const send = () => [...container.querySelectorAll('button')].find((el) => el.textContent === 'Reply')!.click()
  await act(async () => root.render(thread))
  type('First')
  await act(async () => send())
  act(() => root.render(null))
  await act(async () => root.render(thread))
  expect(field().value).toBe('First')
  expect(useStore.getState().commentReplyDrafts[note.id]?.failed).toBe(true)
  act(send)
  type('Another thought')
  await act(async () => finish())
  expect(field().value).toBe('Another thought')
  expect(post).toHaveBeenCalledTimes(2)
  act(() => useStore.getState().upsertComment({ ...note, resolvedAt: 2, resolvedBy: 'Ada' }))
  expect(useStore.getState().commentReplyDrafts[note.id]).toBeUndefined()
})

it('keeps the same draft and mention when moving between the panel and pin, then follows resolution', async () => {
  const { api } = await import('../src/lib/api')
  const { CommentThread } = await import('../src/components/CommentPopovers')
  const comment: ElementComment = {
    id: 'fare',
    canvasId: 'trip',
    frameId: 'card',
    from: 'Leo',
    text: 'Price per person?',
    at: 5,
    snippet: '',
  }
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([{ id: 'sam', name: 'Sam Lee' }])
  const send = vi.fn().mockResolvedValue(undefined)
  useStore.setState({
    canvas: {
      id: 'trip',
      role: 'comment',
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'card', pageId: 'p', name: 'Trip detail' }],
    } as Canvas,
    activePageId: 'p',
    openCommentThreadId: null,
    comments: [comment],
    commentReplyDrafts: {},
  })
  const review = (note: ElementComment) => (
    <>
      <CommentsPanel />
      <CommentThread thread={[note]} onReply={send} onResolve={() => {}} onRetry={() => {}} />
    </>
  )
  await act(async () => root.render(review(comment)))
  const input = container.querySelector('textarea')!
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '@Sa')
    input.setSelectionRange(3, 3)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  act(() => useStore.getState().setOpenCommentThread(comment.id))
  expect(container.querySelector('textarea')?.value).toBe('@Sam Lee ')
  expect(container.querySelectorAll('textarea')).toHaveLength(1)
  const action = (label: string) => [...container.querySelectorAll('button')].find((el) => el.textContent === label)!
  expect(action('Resolve').disabled).toBe(true)
  await act(async () => action('Reply').click())
  expect(send).toHaveBeenCalledWith('@Sam Lee ', ['sam'])
  const done = { ...comment, resolvedAt: 6, resolvedBy: 'Sam Lee' }
  act(() => {
    useStore.getState().upsertComment(done)
    root.render(review(done))
  })
  expect(useStore.getState().openCommentThreadId).toBe('fare')
  expect(container.querySelector('[aria-pressed=true]')?.textContent).toContain('Resolved')
  expect(container.querySelector('[data-comment-popover] [role=status]')?.textContent).toContain('Sam Lee')
  expect(container.querySelector('textarea, [data-comment-popover] input')).toBeNull()
  expect(container.querySelector('[aria-label="Copy link to comment"]')).toBeTruthy()
  act(() => useStore.getState().setComments([]))
  expect(useStore.getState().openCommentThreadId).toBeNull()
})

it('searches other pages and preserves the query, scope and drafts across panel returns', async () => {
  const { api } = await import('../src/lib/api')
  vi.spyOn(api, 'canvasPeople').mockResolvedValue([])
  const pin: ElementComment = {
    id: 'fare',
    canvasId: 'trip',
    pageId: 'tickets',
    x: 1540,
    y: 200,
    text: 'Which total?',
    snippet: '',
    from: 'Ada',
    at: 1,
  }
  const reply = { ...pin, id: 'reply', parentId: pin.id, text: 'Include the upgrade.', from: 'Sam', at: 2 }
  const canvas: Canvas = {
    id: 'trip',
    name: 'Trip',
    createdAt: 1,
    updatedAt: 3,
    role: 'comment',
    pages: [
      { id: 'home', name: 'Overview' },
      { id: 'tickets', name: 'Tickets' },
    ],
    frames: [],
  }
  useStore.setState({
    canvas,
    activePageId: 'home',
    flyTo: null,
    comments: [pin, reply, { ...reply, id: 'later', text: 'Approved', at: 3 }],
    commentReplyDrafts: { fare: { text: 'I’ll check.', mentions: [] } },
  })
  const panel = <CommentsPanel />
  await act(async () => root.render(panel))
  const input = () => container.querySelector<HTMLInputElement>('[aria-label="Search comments"]')!
  const row = () => container.querySelector<HTMLButtonElement>('[aria-label*="Which total"]')
  const store = useStore.getState
  expect(row()?.getAttribute('aria-label')).toContain('Tickets')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'upgrade')
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(store()).toMatchObject({ activePageId: 'home', flyTo: null, openCommentThreadId: null })
  expect(container.textContent).toContain(reply.text)
  expect(container.textContent).not.toContain('Approved')
  act(() => store().setCommentFilters({ pageOnly: true }))
  expect(row()).toBeNull()
  act(() => root.render(null))
  await act(async () => root.render(panel))
  expect(input().value).toBe('upgrade')
  expect(row()).toBeNull()
  await act(async () => store().setCommentFilters({ pageOnly: false }))
  expect(container.querySelector('textarea')?.value).toBe('I’ll check.')
  act(() => row()!.click())
  expect(store()).toMatchObject({
    activePageId: 'tickets',
    openCommentThreadId: pin.id,
    commentTargetId: reply.id,
    flyTo: { point: { x: 1540, y: 200 } },
  })
  act(() => store().setRole('view', false))
  act(() => store().setOpenCommentThread(null))
  expect(container.querySelector('textarea')).toBeNull()
  expect(store().commentTargetId).toBeNull()
  act(() => store().setCanvas(null))
  expect(store().commentFilters).toEqual(useStore.getInitialState().commentFilters)
})
