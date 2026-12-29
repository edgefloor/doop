// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { FrameApprovalControl } from '../src/components/FrameApproval'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '../src/components/ui/context-menu'
import { FrameContextMenu } from '../src/components/FrameContextMenu'
import { Inspector } from '../src/components/Inspector'
import { api, ApiError } from '../src/lib/api'
import { getLocale } from '../src/lib/i18n'
import { editorSession } from '../src/lib/editorSession'
import { setFramesStatus } from '../src/lib/frameApproval'
import { DEFAULT_FRAME_STATUSES } from '../shared/frameStatuses'
import { useStore } from '../src/lib/store'
import { useFrameSaves } from '../src/lib/frameSaves'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const frame: Frame = {
  id: 'f',
  canvasId: 'c',
  name: 'Checkout',
  x: 0,
  y: 0,
  width: 640,
  height: 480,
  html: '<h1>Checkout</h1>',
  createdAt: 1,
  updatedAt: 10,
  updatedBy: 'Designer',
}
const approved: Frame = {
  ...frame,
  updatedAt: 11,
  approval: {
    status: 'ready_for_dev',
    statusId: 'approved',
    category: 'approved',
    approvedBy: 'Reviewer',
    approvedByUserId: 'reviewer',
    approvedAt: 11,
    approvedFrameUpdatedAt: 10,
  },
}
let root: Root
let container: HTMLDivElement

const onHistory = vi.fn()

function Control({ unsaved = false }: { unsaved?: boolean }) {
  const current = useStore((s) => s.canvas!.frames[0]!)
  return (
    <TooltipProvider delayDuration={0}>
      <FrameApprovalControl frame={current} hasUnsavedChanges={unsaved} onHistory={onHistory} />
    </TooltipProvider>
  )
}
const APPROVED = DEFAULT_FRAME_STATUSES.find((s) => s.id === 'approved')!
const REVIEW = { status: 'needs_review' as const, category: 'review' as const, reopened: true }

function picker() {
  return container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Status"]')!
}
function key(el: Element, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
  })
}
function open() {
  act(() => picker().focus())
  key(picker(), 'ArrowDown')
}
function option(name: string) {
  return [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent === name)!
}
/** Is signing off held back? Reads the Approved option, then closes the list. */
function approveHeld() {
  open()
  const held = option('Approved').hasAttribute('data-disabled')
  key(option('Approved'), 'Escape')
  return held
}
async function choose(name: string) {
  open()
  await act(async () => key(option(name), 'Enter'))
}

beforeEach(() => {
  onHistory.mockClear()
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [frame], createdAt: 1, updatedAt: 10 })
  useStore.setState({ streams: {}, notice: null })
  useFrameSaves.setState({ pending: {} })
  Element.prototype.scrollIntoView ??= () => {}
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<Control />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
  localStorage.removeItem('tondo:inspector-html')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

it('waits for confirmation, describes the status with visible attribution, and lets a person move it back to draft', async () => {
  let finish!: (result: Frame) => void
  const save = vi.spyOn(api, 'setFrameStatus').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  expect(picker().textContent).toContain('Draft')
  await choose('Approved')
  expect(picker().getAttribute('aria-disabled')).toBe('true')
  expect(picker().getAttribute('aria-busy')).toBe('true')
  open()
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Saving…')
  expect(useStore.getState().canvas!.frames[0]!.approval).toBeUndefined()
  expect(save).toHaveBeenCalledWith('f', 'approved', 10)
  await act(async () => finish(approved))
  expect(picker().getAttribute('aria-disabled')).toBe('false')
  expect(picker().textContent).toContain('Approved')
  expect(container.textContent).toContain('approved for implementation')
  const description = document.getElementById(picker().getAttribute('aria-describedby')!)!
  expect(description.textContent).toContain('Set by Reviewer')
  expect(description.textContent).toContain(
    new Date(11).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
  )
  save.mockResolvedValueOnce({ ...approved, updatedAt: 12, approval: null })
  await choose('Draft')
  expect(save).toHaveBeenLastCalledWith('f', 'draft', 11)
  expect(picker().textContent).toContain('Draft')
})

it('shows a reopened sign-off after a remote edit and holds sign-off during streaming or unsaved edits', () => {
  act(() => useStore.getState().upsertFrame({ ...approved, approval: { ...approved.approval!, ...REVIEW } }))
  expect(container.textContent).toContain('Previously approved by Reviewer')
  expect(container.textContent).toContain('Changed since approval')
  expect(picker().textContent).toContain('Ready for review')
  open()
  expect(option('Approved').hasAttribute('data-disabled')).toBe(false)
  key(option('Approved'), 'Escape')
  act(() => useStore.setState({ streams: { f: { name: 'Agent', color: '#000' } } }))
  expect(container.textContent).toContain('Wait for changes to finish saving')
  open()
  expect(option('Approved').hasAttribute('data-disabled')).toBe(true)
  expect(option('Implemented').hasAttribute('data-disabled')).toBe(true)
  expect(option('Draft').hasAttribute('data-disabled')).toBe(false)
  key(option('Draft'), 'Escape')
  act(() => {
    useStore.setState({ streams: {} })
    root.render(<Control unsaved />)
  })
  expect(container.textContent).toContain('Resolve the unsaved draft')
  open()
  expect(option('Approved').hasAttribute('data-disabled')).toBe(true)
})

it('lets a restricted editor inspect a reopened sign-off after losing permission mid-pick', () => {
  const save = vi.spyOn(api, 'setFrameStatus')
  act(() =>
    useStore.getState().upsertFrame({
      ...approved,
      approval: { ...approved.approval!, ...REVIEW, approvedVia: 'Orbit' },
    }),
  )
  open()
  act(() => useStore.getState().setRole('edit', false))
  expect(picker().disabled).toBe(true)
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(container.textContent).toContain('Previously approved by Reviewer via Orbit')
  expect(container.textContent).toContain('Only approvers can change the status')
  const history = container.querySelector<HTMLButtonElement>('button[data-slot="button"]')!
  expect(history.textContent).toBe('View version history')
  act(() => history.click())
  expect(onHistory).toHaveBeenCalledOnce()
  act(() => useStore.getState().setRole('edit', true))
  expect(picker().disabled).toBe(false)
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('requires a fresh pick to sign off a revision that arrived with the list open', async () => {
  const save = vi.spyOn(api, 'setFrameStatus').mockResolvedValueOnce({ ...approved, updatedAt: 13 })
  key(picker(), 'a')
  expect(save).not.toHaveBeenCalled()
  open()
  act(() => useStore.getState().upsertFrame({ ...frame, updatedAt: 12, html: '<h1>New totals</h1>' }))
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain('This frame changed')
  for (const name of ['Approved', 'Implemented']) {
    expect(option(name).hasAttribute('data-disabled')).toBe(true)
    key(option(name), 'Enter')
  }
  expect(option('Ready for review').hasAttribute('data-disabled')).toBe(false)
  expect(save).not.toHaveBeenCalled()
  key(option('Ready for review'), 'Escape')
  await choose('Approved')
  expect(save).toHaveBeenCalledExactlyOnceWith('f', 'approved', 12)
})

it('offers the workspace’s own statuses', () => {
  act(() =>
    useStore.getState().setFrameStatusesLocal([
      { id: 'todo', name: 'Backlog', color: '#9c9b99', category: 'draft' },
      { id: 'rev', name: 'Design review', color: '#d97706', category: 'review' },
      { id: 'ok', name: 'Signed off', color: '#16a34a', category: 'approved' },
      { id: 'live', name: 'Live', color: '#0177d3', category: 'done' },
    ]),
  )
  expect(picker().textContent).toContain('Backlog')
  open()
  expect([...document.querySelectorAll('[role="option"]')].map((el) => el.textContent)).toEqual([
    'Backlog',
    'Design review',
    'Signed off',
    'Live',
  ])
})

it('keeps a rejected approval as draft and reports the server conflict', async () => {
  vi.spyOn(api, 'setFrameStatus').mockRejectedValueOnce(
    new ApiError(409, JSON.stringify({ error: 'Review the latest design.' })),
  )
  await choose('Approved')
  expect(useStore.getState().canvas!.frames[0]!.approval).toBeUndefined()
  expect(picker().disabled).toBe(false)
  expect(picker().textContent).toContain('Draft')
  expect(useStore.getState().notice?.text).toBe('Review the latest design.')
})

it('keeps a newer collaborator edit when an older approval response arrives', async () => {
  vi.spyOn(api, 'setFrameStatus').mockImplementationOnce(async () => {
    useStore.getState().upsertFrame({
      ...approved,
      html: '<h1>New design</h1>',
      updatedAt: 12,
      approval: { ...approved.approval!, ...REVIEW },
    })
    return approved
  })
  await choose('Approved')
  expect(useStore.getState().canvas!.frames[0]!).toMatchObject({
    html: '<h1>New design</h1>',
    updatedAt: 12,
    approval: { status: 'needs_review' },
  })
})

it('reports partial batch failures without claiming every selected screen was approved', async () => {
  const second = { ...frame, id: 'second' }
  act(() => useStore.getState().upsertFrame(second))
  vi.spyOn(api, 'setFrameStatus').mockResolvedValueOnce(approved).mockRejectedValueOnce(new Error('offline'))
  await act(async () => setFramesStatus([frame, second], APPROVED))
  expect(useStore.getState().canvas!.frames[0]!.approval?.status).toBe('ready_for_dev')
  expect(useStore.getState().canvas!.frames[1]!.approval).toBeUndefined()
  expect(useStore.getState().notice?.text).toContain('1 of 2 screens updated.')
})

it('blocks context-menu approval from the first HTML keystroke until the debounced save completes', async () => {
  vi.useFakeTimers()
  localStorage.setItem('tondo:inspector-html', '1')
  let finish!: (result: Frame) => void
  const update = vi.spyOn(api, 'updateFrame').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const approve = vi.spyOn(api, 'setFrameStatus')
  act(() =>
    root.render(
      <TooltipProvider>
        <Inspector frame={frame} />
        <ContextMenu>
          <ContextMenuTrigger>
            <span data-test-menu>Frame</span>
          </ContextMenuTrigger>
          <FrameContextMenu frame={frame} at={{ current: { x: 0, y: 0 } }} />
        </ContextMenu>
      </TooltipProvider>,
    ),
  )
  const input = container.querySelector('textarea')!
  function type(html: string) {
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, html)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  type('<h1>Edited</h1>')
  type('<h1>Latest edit</h1>')
  expect(useFrameSaves.getState().pending.f).toBe(1)
  act(() => {
    container
      .querySelector('[data-test-menu]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
  })
  const sub = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === 'Set status')!
  key(sub, 'ArrowRight')
  const item = () => document.querySelector<HTMLElement>('[role="menuitem"][data-status="approved"]')!
  expect(item().hasAttribute('data-disabled')).toBe(true)
  await act(async () => setFramesStatus([frame], APPROVED))
  expect(approve).not.toHaveBeenCalled()
  act(() => {
    vi.advanceTimersByTime(700)
  })
  expect(update).toHaveBeenCalledWith('f', { html: '<h1>Latest edit</h1>' }, frame.updatedAt, { requireCommit: true })
  expect(item().hasAttribute('data-disabled')).toBe(true)
  await act(async () => finish({ ...frame, updatedAt: 11, html: '<h1>Latest edit</h1>' }))
  expect(useFrameSaves.getState().pending.f).toBeUndefined()
  expect(item().hasAttribute('data-disabled')).toBe(false)

  // The pending counter also clears after a failed save, leaving an unresolved draft.
  const drafts = editorSession().htmlDrafts
  act(() => drafts.setState({ f: { state: 'dirty', failure: 'conflict', html: '<p>Local</p>' } }))
  expect(item().hasAttribute('data-disabled')).toBe(true)
  await act(async () => setFramesStatus([frame], APPROVED))
  expect(approve).not.toHaveBeenCalled()
  expect(useStore.getState().notice?.text).toContain('Resolve the unsaved draft')
  act(() => drafts.setState({}, true))
  expect(item().hasAttribute('data-disabled')).toBe(false)

  // A submenu that outlives the permission to edit must not authorize a stale click.
  act(() => useStore.getState().setRole('edit', false))
  expect(item().hasAttribute('data-disabled')).toBe(true)
  act(() => useStore.getState().setRole('edit', true))
  const ready = item()
  expect(ready.hasAttribute('data-disabled')).toBe(false)
  try {
    act(() => {
      useStore.getState().setTool('inspect')
      ready.click()
    })
    expect(approve).not.toHaveBeenCalled()
    expect(sub.isConnected).toBe(false)
  } finally {
    act(() => useStore.getState().setTool('select'))
  }
})

it('keeps approval disabled until every overlapping design request has settled', async () => {
  const responses: ((response: Response) => void)[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((resolve) => responses.push(resolve)))
  let first!: Promise<Frame>
  let second!: Promise<Frame>
  act(() => {
    first = api.updateFrame('f', { html: '<p>One</p>' })
    second = api.updateFrame('f', { width: 900 })
  })
  expect(approveHeld()).toBe(true)
  await act(async () => {
    responses[0]!(new Response(JSON.stringify(frame)))
    await first
  })
  expect(approveHeld()).toBe(true)
  await act(async () => {
    responses[1]!(new Response(JSON.stringify(frame)))
    await second
  })
  expect(approveHeld()).toBe(false)
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Offline'))
  await act(async () => {
    await expect(api.updateFrame('f', { height: 500 })).rejects.toThrow('Offline')
  })
  expect(approveHeld()).toBe(false)
})
