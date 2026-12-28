// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { Inspector } from '../src/components/Inspector'
import { CanvasSaveStatus } from '../src/components/HtmlDraftRecovery'
import { saveHtmlDraft } from '../src/hooks/use-frame-html-editor'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { api, ApiError } from '../src/lib/api'
import { editorSession, openEditorSession } from '../src/lib/editorSession'
import { useFrameSaves } from '../src/lib/frameSaves'
import { useStore } from '../src/lib/store'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const a: Frame = {
  id: 'a',
  canvasId: 'c',
  name: 'A',
  html: 'first',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Designer',
}
const b = { ...a, id: 'b', name: 'B', html: 'second' }
let container: HTMLDivElement
let root: Root

function holdSave() {
  let resolve!: (frame: Frame) => void
  let reject!: (error: Error) => void
  vi.mocked(api.updateFrame).mockReturnValueOnce(
    new Promise<Frame>((yes, no) => {
      resolve = yes
      reject = no
    }),
  )
  return { resolve, reject }
}

function show(frame: Frame | null) {
  act(() =>
    root.render(
      frame && (
        <TooltipProvider>
          <Inspector frame={frame} />
        </TooltipProvider>
      ),
    ),
  )
}

const field = () => container.querySelector('textarea')!
function type(html: string) {
  act(() => {
    const input = field()
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, html)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function tick(ms = 700) {
  await act(async () => vi.advanceTimersByTime(ms))
}

beforeEach(() => {
  vi.useFakeTimers()
  openEditorSession('c')
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [a, b], createdAt: 1, updatedAt: 1 })
  useStore.setState({ notice: null })
  vi.spyOn(api, 'updateFrame').mockImplementation(async (id, patch) => ({ ...a, id, ...patch }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  show(a)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  editorSession().dispose()
  useFrameSaves.setState({ pending: {} })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('saves both frames when typing in the next frame before the debounce expires', async () => {
  type('A1')
  type('A2')
  show(b)
  expect(field().value).toBe('second')
  type('B1')
  await tick()
  expect(vi.mocked(api.updateFrame).mock.calls).toEqual([
    ['a', { html: 'A2' }, 1],
    ['b', { html: 'B1' }, 1],
  ])
  expect(useFrameSaves.getState().pending).toEqual({})
  expect(editorSession().history.undo).toMatchObject([{ frameId: 'a' }, { frameId: 'b' }])
})

it('keeps an in-flight draft on a quick return and ignores its failure after more typing', async () => {
  const slow = holdSave()
  type('A1')
  await tick()
  show(b)
  show(a)
  expect(field().value).toBe('A1')
  type('A2')
  await act(async () => slow.reject(new Error('old failure')))
  expect(useStore.getState().notice).toBeNull()
  await tick()
  expect(field().value).toBe('A2')
  expect(container.querySelector('footer')!.textContent).toContain('saved')
})

it('keeps the next frame idle when a previous save completes', async () => {
  const slow = holdSave()
  type('A1')
  await tick()
  show(b)
  await act(async () => slow.resolve(a))
  expect(container.querySelector('footer')!.textContent).toContain('last edit by Designer')
  expect(field().value).toBe('second')
})

it('submits the last edit on close and keeps late failures out of a new visit', async () => {
  const slow = holdSave()
  type('A1')
  show(null)
  openEditorSession('c')
  await tick()
  expect(api.updateFrame).toHaveBeenCalledWith('a', { html: 'A1' }, 1)
  await act(async () => slow.reject(new Error('old failure')))
  expect(useStore.getState().notice).toBeNull()
  expect(editorSession().history.undo).toEqual([])
  expect(useFrameSaves.getState().pending).toEqual({})
})

it('orders slow writes within one frame and keeps their original destination after navigation', async () => {
  vi.mocked(api.updateFrame).mockRestore()
  let release!: (response: Response) => void
  const calls: [string, string, number][] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const { html, expectedUpdatedAt } = JSON.parse(String(init?.body ?? '{}')) as {
      html: string
      expectedUpdatedAt: number
    }
    calls.push([String(url), html, expectedUpdatedAt])
    if (html === 'A1')
      return new Promise<Response>((resolve) => {
        release = resolve
      })
    return Response.json({ ...a, html })
  })
  type('A1')
  await tick()
  type('A2')
  await tick()
  show(b)
  type('B1')
  await tick()
  expect(calls).toEqual([
    ['/api/frames/a', 'A1', 1],
    ['/api/frames/b', 'B1', 1],
  ])
  expect(useFrameSaves.getState().pending.a).toBeGreaterThan(0)
  show(null)
  openEditorSession('other')
  useStore
    .getState()
    .setCanvas({ id: 'other', name: 'Other', frameStore: 'actor', frames: [], createdAt: 1, updatedAt: 1 })
  await act(async () => release(Response.json({ ...a, html: 'A1', updatedAt: 2 })))
  expect(calls).toEqual([
    ['/api/frames/a', 'A1', 1],
    ['/api/frames/b', 'B1', 1],
    ['/api/frames/a', 'A2', 2],
  ])
  expect(editorSession().history.undo).toEqual([])
  expect(useFrameSaves.getState().pending).toEqual({})
})

it('keeps a rejected draft through remote updates and a panel close', async () => {
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new Error('offline'))
  type('unsaved')
  await tick()
  expect(useStore.getState().notice).not.toBeNull()
  show(null)
  show({ ...a, html: 'remote' })
  await tick()
  expect(field().value).toBe('unsaved')
  const picker = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Status"]')!
  act(() => picker.focus())
  act(() => {
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  const approved = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent === 'Approved')
  expect(approved?.hasAttribute('data-disabled')).toBe(true)
})

it('pulls the latest streamed HTML on blur without replacing focused text', async () => {
  act(() => field().focus())
  show({ ...a, html: 'chunk' })
  show({ ...a, html: 'complete' })
  await tick()
  expect(field().value).toBe('first')
  act(() => field().blur())
  await tick(250)
  expect(field().value).toBe('complete')
  expect(api.updateFrame).not.toHaveBeenCalled()
})

it('protects another edit while focused, retains the rejected draft and never adds it to undo', async () => {
  act(() => field().focus())
  const remote = { ...a, html: 'new price', updatedAt: 2 }
  act(() => useStore.getState().upsertFrame(remote))
  show(remote)
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, '{}'))
  type('old price + local title')
  await tick()
  expect(api.updateFrame).toHaveBeenCalledWith('a', { html: 'old price + local title' }, 1)
  expect(editorSession().history.undo).toEqual([])
  expect(container.querySelector('footer')!.textContent).toContain('Unsaved')
  show(null)
  show(remote)
  expect(field().value).toBe('old price + local title')
  expect(container.textContent).toContain('This frame changed')
  const discard = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Discard draft')!
  act(() => discard.click())
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (b) => b.textContent === 'Discard draft',
  )!
  act(() => confirm.click())
  expect(field().value).toBe('new price')
  expect(api.updateFrame).toHaveBeenCalledTimes(1)
})

it('retries a failed draft against its original revision after returning to the frame', async () => {
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new Error('offline'))
  type('local')
  await tick()
  show(null)
  show({ ...a, html: 'remote', updatedAt: 3 })
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, '{}'))
  const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!
  act(() => retry.click())
  await tick()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'local' }, 1)
  expect(editorSession().history.undo).toEqual([])
  expect(container.textContent).toContain('This frame changed')
})

it('recognizes a retry whose reply was lost without claiming a second write or undo', async () => {
  const committed = { ...a, html: 'already on the server', updatedAt: 2 }
  vi.mocked(api.updateFrame)
    .mockRejectedValueOnce(new TypeError('connection closed'))
    .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: committed })))
  type(committed.html)
  await tick()
  const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!
  await act(async () => {
    retry.click()
    retry.click()
  })
  expect(vi.mocked(api.updateFrame).mock.calls).toEqual([
    ['a', { html: committed.html }, 1],
    ['a', { html: committed.html }, 1],
  ])
  expect(editorSession().htmlDrafts.getState().a).toEqual({ state: 'saved' })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(committed)
  expect(editorSession().history.undo).toEqual([])
  expect(useFrameSaves.getState().pending).toEqual({})
})

it('keeps new typing local during a conflict and undoes only the reviewed change', async () => {
  const remote = { ...a, html: 'Friday', updatedAt: 2 }
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: remote })))
  type('Autumn Saturday')
  await tick()
  type('Autumn Friday')
  await tick()
  expect(api.updateFrame).toHaveBeenCalledTimes(1)
  show(null)
  const draft = editorSession().htmlDrafts.getState().a
  if (draft?.state !== 'dirty') throw new Error('missing draft')
  expect(draft.remote).toEqual({ html: 'Friday', updatedAt: 2 })
  vi.mocked(api.updateFrame).mockResolvedValueOnce({ ...a, html: 'Autumn Friday', updatedAt: 3 })
  await saveHtmlDraft('a', draft)
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Autumn Friday' }, 2)
  expect(editorSession().history.undo).toMatchObject([
    {
      frameId: 'a',
      before: { html: 'Friday' },
      after: { html: 'Autumn Friday' },
      version: 3,
      discrete: true,
    },
  ])
})

it('does not clear a draft when a matching conflict reply trails a newer room edit', async () => {
  const slow = holdSave()
  type('mine')
  await tick()
  const latest = { ...a, html: 'theirs', updatedAt: 3 }
  act(() => useStore.getState().upsertFrame(latest))
  await act(async () => slow.reject(new ApiError(409, JSON.stringify({ frame: { ...a, html: 'mine', updatedAt: 2 } }))))
  expect(editorSession().htmlDrafts.getState().a).toMatchObject({ html: 'mine', failure: 'conflict' })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(latest)
})

it('keeps a queued draft for copying after demotion, and never saves it to a deleted frame', async () => {
  type('kept')
  act(() => useStore.getState().setRole('view', false))
  show(null)
  await tick()
  const draft = editorSession().htmlDrafts.getState().a
  if (draft?.state !== 'dirty') throw new Error('missing draft')
  expect(draft).toMatchObject({ failure: 'retry', html: 'kept' })
  await saveHtmlDraft('a', draft)
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [b], createdAt: 1, updatedAt: 1 })
  await saveHtmlDraft('a', draft)
  expect(api.updateFrame).not.toHaveBeenCalled()
  expect(useFrameSaves.getState().pending).toEqual({})
})

it('offers the right draft after a panel close, including copy-only recovery after losing edit access', async () => {
  vi.mocked(api.updateFrame).mockRejectedValue(new TypeError('offline'))
  type('first draft')
  await tick()
  show(b)
  type('second draft')
  await tick()
  show(null)
  act(() => root.render(<CanvasSaveStatus connected={false} readOnly={false} />))
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Review unsaved drafts (2)"]')!
  act(() => trigger.click())
  const code = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!
  expect(code().value).toBe('first draft')
  const picker = document.querySelector<HTMLButtonElement>('[role="dialog"] [role="combobox"]')!
  act(() => picker.focus())
  act(() => {
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  const second = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === 'B')!
  act(() => second.click())
  expect(code().value).toBe('second draft')
  act(() => useStore.getState().setRole('view', false))
  expect(code().readOnly).toBe(true)
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Try again')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Copy')
  expect(api.updateFrame).toHaveBeenCalledTimes(2)
})
