// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { Inspector } from '../src/components/Inspector'
import { CanvasSaveStatus, MissingCanvas } from '../src/components/HtmlDraftRecovery'
import { saveHtmlDraft } from '../src/hooks/use-frame-html-editor'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { api, ApiError } from '../src/lib/api'
import { editorSession, openEditorSession } from '../src/lib/editorSession'
import { useFrameSaves } from '../src/lib/frameSaves'
import { recordUpdate, redo, undo } from '../src/lib/history'
import { resetLocalEdits } from '../src/lib/localEdits'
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
  resetLocalEdits()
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
    ['a', { html: 'A2' }, 1, { requireCommit: true }],
    ['b', { html: 'B1' }, 1, { requireCommit: true }],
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
  expect(api.updateFrame).toHaveBeenCalledWith('a', { html: 'A1' }, 1, { requireCommit: true })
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
  expect(api.updateFrame).toHaveBeenCalledWith('a', { html: 'old price + local title' }, 1, { requireCommit: true })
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
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'local' }, 1, { requireCommit: true })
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
    ['a', { html: committed.html }, 1, { requireCommit: true }],
    ['a', { html: committed.html }, 1, { requireCommit: true }],
  ])
  expect(editorSession().htmlDrafts.getState().a).toEqual({ state: 'saved' })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(committed)
  expect(editorSession().history.undo).toEqual([])
  expect(useFrameSaves.getState().pending).toEqual({})
})

async function failedDraft() {
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new TypeError('offline'))
  type('Autumn Friday')
  await tick()
  show(null)
  const draft = editorSession().htmlDrafts.getState().a
  if (draft?.state !== 'dirty') throw new Error('missing draft')
  return draft
}

it('starts a new typing burst after a matching receipt and leaves older Undo conditional', async () => {
  recordUpdate('a', { html: 'old' }, { html: a.html })
  const draft = await failedDraft()
  const saved = { ...a, html: draft.html, updatedAt: 2 }
  vi.mocked(api.updateFrame).mockRejectedValueOnce(
    new ApiError(409, JSON.stringify({ frame: saved, currentOnly: true })),
  )
  await saveHtmlDraft('a', draft)
  show(saved)
  type('new burst')
  vi.mocked(api.updateFrame).mockResolvedValueOnce({ ...saved, html: 'new burst', updatedAt: 3 })
  await tick()
  show(null)
  expect(editorSession().history.undo).toMatchObject([
    { before: { html: 'old' }, after: { html: 'first' } },
    { before: { html: draft.html }, after: { html: 'new burst' } },
  ])
})

it('protects an earlier Redo when a retry matches without claiming a new step', async () => {
  show(null)
  recordUpdate('a', { html: a.html }, { html: 'earlier edit' })
  await undo()
  resetLocalEdits()
  show(a)
  const draft = await failedDraft()
  const saved = { ...a, html: draft.html, updatedAt: 2 }
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: saved })))
  await saveHtmlDraft('a', draft)
  const peer = { ...a, html: 'peer', updatedAt: 3 }
  useStore.getState().upsertFrame(peer)
  vi.mocked(api.updateFrame).mockClear()
  await redo()
  expect(api.updateFrame).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
  expect(editorSession().history).toMatchObject({ undo: [], redo: [] })
})

it('pins an older compatible Undo even if more typing overtook the matching receipt', async () => {
  recordUpdate('a', { html: 'old' }, { html: a.html })
  const draft = await failedDraft()
  const pending = holdSave()
  const saving = saveHtmlDraft('a', draft)
  show(a)
  type('next draft')
  const matched = { ...a, html: draft.html, updatedAt: 2 }
  await act(async () => {
    pending.reject(new ApiError(409, JSON.stringify({ frame: matched, currentOnly: true })))
    await saving
  })
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new TypeError('offline'))
  await tick()
  show(null)
  const peer = { ...a, html: 'peer', updatedAt: 3 }
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: peer })))
  await undo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'old' }, 1, { requireCommit: true })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
  expect(editorSession().htmlDrafts.getState().a).toMatchObject({ html: 'next draft', failure: 'retry' })
})

it('guards the autosave after editing a draft whose confirmed Apply was interrupted', async () => {
  const remote = { ...a, html: 'Friday', updatedAt: 2 }
  vi.mocked(api.updateFrame)
    .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: remote })))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce({ ...a, html: 'Autumn Friday', updatedAt: 3 })
  type('Autumn Saturday')
  await tick()
  show(null)
  const draft = editorSession().htmlDrafts.getState().a
  if (draft?.state !== 'dirty') throw new Error('missing draft')
  await saveHtmlDraft('a', draft)
  expect(editorSession().htmlDrafts.getState().a).toMatchObject({ failure: 'retry' })
  show(remote)
  type('Autumn Friday')
  await tick()
  show(null)
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Autumn Friday' }, 2, { requireCommit: true })
  const peer = { ...a, html: 'Thursday', updatedAt: 4 }
  useStore.getState().upsertFrame(peer)
  await undo()
  expect(api.updateFrame).toHaveBeenCalledTimes(3)
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
  expect(useStore.getState().notice?.text).toContain('Can’t undo')
})

it('keeps a copy when the frame disappears before a successful retry returns', async () => {
  const draft = await failedDraft()
  const slow = holdSave()
  const retry = saveHtmlDraft('a', draft)
  useStore.getState().removeFrame('a')
  slow.resolve({ ...a, html: draft.html, updatedAt: 2 })
  await retry
  await tick(2000)
  expect(editorSession().htmlDrafts.getState().a).toMatchObject({ html: draft.html, failure: 'retry' })
  expect(editorSession().history.undo).toEqual([])
  expect(useStore.getState().canvas?.frames).toEqual([b])
})

it('accepts the saved HTML after actor metadata arrives at the same revision', async () => {
  const draft = await failedDraft()
  useStore.getState().setCanvas({ ...useStore.getState().canvas!, frameStore: 'actor' })
  const slow = holdSave()
  const retry = saveHtmlDraft('a', draft)
  const saved = { ...a, html: draft.html, updatedAt: 2 }
  useStore.getState().upsertFrameMeta({ ...saved, x: 90 })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: 'first', updatedAt: 2 })
  slow.resolve(saved)
  await retry
  expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: draft.html, updatedAt: 2, x: 90 })
  await undo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'first' }, 2, { requireCommit: true })
})

async function applyReviewedDraft() {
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
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Autumn Friday' }, 2, { requireCommit: true })
}

it('undoes and redoes only the reviewed change, even before room echoes arrive', async () => {
  await applyReviewedDraft()
  expect(editorSession().history.undo).toMatchObject([
    {
      frameId: 'a',
      before: { html: 'Friday' },
      after: { html: 'Autumn Friday' },
      version: 3,
      discrete: true,
    },
  ])
  vi.mocked(api.updateFrame)
    .mockResolvedValueOnce({ ...a, html: 'Friday', updatedAt: 4 })
    .mockResolvedValueOnce({ ...a, html: 'Autumn Friday', updatedAt: 5 })
  await undo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Friday' }, 3, { requireCommit: true })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: 'Friday', updatedAt: 4 })
  await redo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Autumn Friday' }, 4, { requireCommit: true })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: 'Autumn Friday', updatedAt: 5 })
})

for (const direction of ['undo', 'redo'] as const) {
  const replay = direction === 'undo' ? undo : redo
  const version = direction === 'undo' ? 3 : 4
  const peer = { ...a, html: 'Thursday', updatedAt: version + 1 }

  async function prepareReplay() {
    await applyReviewedDraft()
    if (direction === 'redo') {
      vi.mocked(api.updateFrame).mockResolvedValueOnce({ ...a, html: 'Friday', updatedAt: version })
      await undo()
    }
    vi.mocked(api.updateFrame).mockClear()
  }

  it(`keeps recovery ${direction} available after a network failure`, async () => {
    await prepareReplay()
    const source = direction === 'undo' ? 'Autumn Friday' : 'Friday'
    const target = direction === 'undo' ? 'Friday' : 'Autumn Friday'
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(api.updateFrame)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ...a, html: target, updatedAt: version + 1 })
    await replay()
    expect(log).toHaveBeenCalledWith(`${direction} failed`, expect.any(Error))
    expect(useStore.getState().notice?.text).toContain('Please try again')
    expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: source, updatedAt: version })
    expect(editorSession().history[direction]).toHaveLength(1)
    await replay()
    expect(api.updateFrame).toHaveBeenCalledTimes(2)
    expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: target }, version, { requireCommit: true })
    expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: target, updatedAt: version + 1 })
  })

  it(`refuses recovery ${direction} after a peer edit reaches the canvas`, async () => {
    await prepareReplay()
    useStore.getState().upsertFrame(peer)
    await replay()
    expect(api.updateFrame).not.toHaveBeenCalled()
    expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
    expect(useStore.getState().notice?.text).toContain(`Can’t ${direction}`)
    expect(editorSession().history).toMatchObject({ undo: [], redo: [] })
  })

  it(`pins recovery ${direction} to the checked source when a peer wins at the server`, async () => {
    await prepareReplay()
    vi.mocked(api.updateFrame).mockRestore()
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ frame: peer }, { status: 409 }))
    await replay()
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      html: direction === 'undo' ? 'Friday' : 'Autumn Friday',
      expectedUpdatedAt: version,
    })
    expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
    expect(useStore.getState().notice?.text).toContain(`Can’t ${direction}`)
    expect(editorSession().history).toMatchObject({ undo: [], redo: [] })
  })
}

it.each(['room', 'conflict'])('keeps a copy when the %s confirms the target of an interrupted Undo', async (via) => {
  await applyReviewedDraft()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(api.updateFrame).mockClear().mockRejectedValueOnce(new TypeError('lost reply'))
  await undo()
  const inverse = { ...a, html: 'Friday', updatedAt: 4 }
  if (via === 'room') useStore.getState().upsertFrame(inverse)
  else vi.mocked(api.updateFrame).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ frame: inverse })))
  await undo()
  expect(api.updateFrame).toHaveBeenCalledTimes(via === 'room' ? 1 : 2)
  expect(editorSession().history).toMatchObject({ undo: [], redo: [] })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(inverse)
  expect(editorSession().htmlDrafts.getState().a).toMatchObject({
    state: 'dirty',
    html: 'Autumn Friday',
    remote: { html: 'Friday', updatedAt: 4 },
    failure: 'conflict',
  })
})

it('never replaces a newer draft when retrying an interrupted Undo', async () => {
  await applyReviewedDraft()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(api.updateFrame).mockRejectedValueOnce(new TypeError('lost reply'))
  await undo()
  useStore.getState().upsertFrame({ ...a, html: 'Friday', updatedAt: 4 })
  const newer = { state: 'dirty', html: 'Spring Friday', failure: 'retry' } as const
  const { htmlDrafts, history } = editorSession()
  htmlDrafts.setState({ a: newer })
  await undo()
  expect(htmlDrafts.getState().a).toBe(newer)
  expect(history.undo).toHaveLength(1)
  htmlDrafts.setState({}, true)
  await undo()
  expect(htmlDrafts.getState().a).toMatchObject({ html: 'Autumn Friday', failure: 'conflict' })
  expect(history.undo).toHaveLength(0)
})

it('does not claim a draft or Redo when a peer independently restores the prior source', async () => {
  await applyReviewedDraft()
  useStore.getState().upsertFrame({ ...a, html: 'Friday', updatedAt: 4 })
  await undo()
  expect(api.updateFrame).toHaveBeenCalledTimes(2)
  expect(editorSession().htmlDrafts.getState().a?.state).not.toBe('dirty')
  expect(editorSession().history).toMatchObject({ undo: [], redo: [] })
})

it('can undo a recovered draft after a move leaves its HTML intact', async () => {
  await applyReviewedDraft()
  const moved = { ...a, html: 'Autumn Friday', updatedAt: 4, x: 90 }
  useStore.getState().upsertFrame(moved)
  vi.mocked(api.updateFrame).mockResolvedValueOnce({ ...moved, html: 'Friday', updatedAt: 5 })
  await undo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('a', { html: 'Friday' }, 4, { requireCommit: true })
  expect(useStore.getState().canvas?.frames[0]).toMatchObject({ html: 'Friday', x: 90 })
})

it('leaves earlier edits available after refusing a recovered draft undo', async () => {
  recordUpdate('b', { x: 0 }, { x: 10 }, true)
  await applyReviewedDraft()
  useStore.getState().upsertFrame({ ...a, html: 'Thursday', updatedAt: 4 })
  await undo()
  await undo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('b', { x: 0 })
  await redo()
  expect(api.updateFrame).toHaveBeenLastCalledWith('b', { x: 10 })
})

it('keeps a room edit that overtakes the reply to a successful recovery undo', async () => {
  await applyReviewedDraft()
  const peer = { ...a, html: 'Thursday', updatedAt: 5 }
  vi.mocked(api.updateFrame).mockImplementationOnce(async () => {
    useStore.getState().upsertFrame(peer)
    return { ...a, html: 'Friday', updatedAt: 4 }
  })
  await undo()
  await redo()
  expect(api.updateFrame).toHaveBeenCalledTimes(3)
  expect(useStore.getState().canvas?.frames[0]).toMatchObject(peer)
  expect(useStore.getState().notice?.text).toContain('Can’t redo')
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

it('keeps pending and queued drafts copyable after a 4404, even if a save later reports success', async () => {
  const slow = holdSave()
  type('first draft')
  await tick()
  show(b)
  type('second draft')
  act(() => useStore.getState().setCanvasNotFound(true))
  try {
    show(null)
    act(() => root.render(<MissingCanvas canvasId="c" />))
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Review unsaved drafts (2)"]')!
    act(() => button.click())
    const code = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!
    expect(code.readOnly).toBe(true)
    expect(code.value).toBe('first draft')
    await act(async () => slow.resolve({ ...a, html: 'first draft', updatedAt: 2 }))
    await tick(2000)
    expect(code.isConnected).toBe(true)
    expect(code.value).toBe('first draft')
    expect(editorSession().htmlDrafts.getState().b).toMatchObject({ state: 'dirty', html: 'second draft' })
    expect(api.updateFrame).toHaveBeenCalledTimes(1)
    expect(editorSession().history.undo).toHaveLength(0)
    expect(useFrameSaves.getState().pending).toEqual({})
  } finally {
    act(() => useStore.getState().setCanvasNotFound(false))
  }
})
