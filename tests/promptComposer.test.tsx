// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTask, Canvas, TaskFeedback } from '../shared/types'

/**
 * The prompt composer lives at the bottom of the Agents tab: Enter
 * queues the card, ⇧Enter breaks the line, and a ⌘/ focus request from the
 * page lands the keyboard in it.
 */

const mocks = vi.hoisted(() => ({
  addCard: vi.fn(() => Promise.resolve({})),
  retryTaskFeedback: vi.fn<typeof import('../src/lib/api').api.retryTaskFeedback>(),
  sendTaskFeedback: vi.fn<typeof import('../src/lib/api').api.sendTaskFeedback>().mockResolvedValue({}),
  copyCanvasPrompt: vi.fn(() => Promise.resolve()),
  orbitInstructions: vi.fn<typeof import('../src/lib/api').api.orbitInstructions>(),
  saveOrbitInstructions: vi.fn<typeof import('../src/lib/api').api.saveOrbitInstructions>(),
  frameVersions: vi.fn<typeof import('../src/lib/api').api.frameVersions>(),
  uploadImageFrames: vi.fn<typeof import('../src/lib/frameClipboard').uploadImageFrames>().mockResolvedValue([]),
  agentAllowance: vi.fn(() => Promise.resolve({ used: 0, limit: 5, byoModel: false })),
  agentRunners: vi.fn<() => Promise<import('../shared/agentRunner').AgentRunners>>(),
}))
vi.mock('../src/lib/canvasPrompt', () => ({ copyCanvasPrompt: mocks.copyCanvasPrompt }))
vi.mock('../src/lib/api', () => ({
  api: {
    addCard: mocks.addCard,
    sendTaskFeedback: mocks.sendTaskFeedback,
    retryTaskFeedback: mocks.retryTaskFeedback,
    orbitInstructions: mocks.orbitInstructions,
    saveOrbitInstructions: mocks.saveOrbitInstructions,
    frameVersions: mocks.frameVersions,
    agentAllowance: mocks.agentAllowance,
    /* the composer's model picker lists the connections a task can run on */
    agentRunners: mocks.agentRunners,
    /* the Activity tab reads its lines when shown */
    canvasActivity: () => Promise.resolve([]),
  },
  ApiError: class ApiError extends Error {},
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: { id: 'alice' } } }) } }))
vi.mock(import('../src/lib/me'), async (original) => ({
  ...(await original()),
  currentMe: () => ({ id: 'alice', name: 'Alice', email: 'alice@test.dev', admin: false, billing: true, plan: 'free' }),
}))
vi.mock('../src/lib/frameClipboard', () => ({ uploadImageFrames: mocks.uploadImageFrames }))
vi.mock('../src/components/ChatPanel', () => ({ ChatPanel: () => null }))
vi.mock('../src/components/MemoryPanel', () => ({ MemoryPanel: () => null }))

const { useStore } = await import('../src/lib/store')
const { useRunnerPick } = await import('../src/lib/runnerPick')
const { ActivityPanel } = await import('../src/components/ActivityPanel')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const canvas = { id: 'c1', name: 'Canvas', frames: [], pages: [] } as unknown as Canvas

let container: HTMLDivElement
let root: Root

async function render(surface: 'floating' | 'inline' = 'floating') {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <ActivityPanel canvasId="c1" onClose={() => {}} surface={surface} />
      </TooltipProvider>,
    ),
  )
}

function composer(label = 'Ask Orbit'): HTMLTextAreaElement {
  const ta = container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)
  if (!ta) throw new Error(`${label} composer not rendered`)
  return ta
}

function button(label: string) {
  const match = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  )
  if (!match) throw new Error('No button ' + label)
  return match
}

async function click(label: string) {
  await act(async () => button(label).click())
}

async function choose(label: string) {
  const field = Array.from(document.querySelectorAll('label'))
    .find((l) => l.textContent === label)
    ?.querySelector('input')
  if (!field) throw new Error('No reference ' + label)
  await act(async () => field.click())
}

async function type(text: string, ta = composer()) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(ta, text)
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function press(key: string, init: KeyboardEventInit = {}, ta = composer()) {
  await act(async () => {
    ta.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  useRunnerPick.setState({ runners: null, stored: null })
  mocks.orbitInstructions.mockResolvedValue({
    project: { text: 'Think mobile first', canEdit: true },
    organization: { text: 'Use our brand', canEdit: false },
  })
  mocks.agentRunners.mockImplementation(() => Promise.resolve({ runners: [] }))
  useStore.setState({
    canvas,
    connected: true,
    panelTab: 'tasks',
    activePageId: null,
    tasks: [],
    feedback: [],
    composerFocusAt: 0,
    limitWall: false,
    composerDrafts: {},
    orbitDraft: undefined,
    composerSend: null,
    flyTo: null,
    selectedId: null,
    selectedIds: [],
    selectedElement: null,
    selectedElements: [],
  })
})

const switchTab = (tab: 'tasks' | 'activity') => act(async () => useStore.getState().setPanelTab(tab))
const frameOn = (canvasId: string, id: string) =>
  ({ id, canvasId, name: id, x: 0, y: 0, width: 1, height: 1, html: '<p/>' }) as unknown as Canvas['frames'][number]
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function pasteImages(...sizes: number[]) {
  const clipboard = new DataTransfer()
  for (const [i, size] of sizes.entries()) {
    const file = new File([], `page-${i}.png`, { type: 'image/png' })
    Object.defineProperty(file, 'size', { value: size })
    clipboard.items.add(file)
  }
  await act(async () => {
    composer().dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true }))
  })
}

describe('replies in the Agents tab', () => {
  const task: AgentTask = {
    id: 'hero',
    queuedBy: 'Alice',
    queuedByUserId: 'alice',
    agentName: 'Doop',
    color: '#000',
    status: 'Design a hero',
    startedAt: 1,
    endedAt: 2,
    reply: 'Added a headline.',
  }
  const feedback: TaskFeedback = {
    id: 'follow-up',
    taskId: task.id,
    canvasId: canvas.id,
    agentName: 'Doop',
    from: 'Alice',
    fromUserId: 'alice',
    text: 'Make it blue',
    at: 3,
  }
  function replyButtons() {
    const buttons = container.querySelectorAll<HTMLButtonElement>('section[aria-label="Chat with the agents"] button')
    return Array.from(buttons).filter((b) => b.textContent === 'Reply' || b.getAttribute('aria-label') === 'Reply')
  }

  beforeEach(() => {
    useStore.setState({ tasks: [task] })
  })

  it('only offers Reply on completed exchanges belonging to this account', async () => {
    useStore.setState({
      tasks: [
        task,
        { ...task, id: 'other', queuedByUserId: 'bob', status: 'Another hero' },
        { ...task, id: 'working', endedAt: undefined, status: 'Still working' },
        { ...task, id: 'failed', failedAt: 2, status: 'Failed task' },
      ],
    })
    await render()
    expect(replyButtons()).toHaveLength(1)
    await click('Reply')
    await type('Try again', composer('Reply'))
    await click('Send reply')
    expect(mocks.sendTaskFeedback).toHaveBeenCalledWith(task.id, 'Try again')
  })

  it('keeps task replies out of a read-only canvas', async () => {
    useStore.setState({ canvas: { ...canvas, role: 'view' } })
    await render()
    expect(replyButtons()).toHaveLength(0)
    expect(container.querySelector('textarea[aria-label="Reply"]')).toBeNull()
  })

  it.each(['Escape', 'Cancel reply'])('focuses a separate field and restores the draft on %s', async (cancel) => {
    await render()
    await type('An unrelated draft')
    const trigger = button('Reply')
    await act(async () => {
      trigger.focus()
      trigger.click()
    })
    const field = composer('Reply')
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('')
    expect(container.querySelector('textarea[aria-label="Ask Orbit"], button[aria-label="Send"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Attach images"]')).toBeNull()
    await type('Leave this unsent', field)
    expect(useStore.getState().composerDrafts.c1).toBe('An unrelated draft')
    if (cancel === 'Escape') await press('Escape', {}, field)
    else await click('Cancel reply')
    expect(container.querySelector('textarea[aria-label="Reply"]')).toBeNull()
    expect(composer().value).toBe('An unrelated draft')
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    expect(mocks.addCard).not.toHaveBeenCalled()
  })

  it('continues saved feedback on the original task without a selection, sending only on plain Enter', async () => {
    useStore.setState({
      tasks: [{ ...task, id: 'later', status: 'Design a footer', startedAt: 5, endedAt: 6 }, task],
      feedback: [{ ...feedback, claimedBy: 'Doop', completedAt: 4, reply: 'Changed the color.' }],
    })
    await render()
    await type('Save for later')
    const replies = replyButtons()
    expect(replies).toHaveLength(3)
    await act(async () => replies[1]!.click())
    const field = composer('Reply')
    const label = document.getElementById(field.getAttribute('aria-describedby')!)
    expect(label?.textContent).toContain(task.status)
    await type('  Darker blue  ', field)
    await press('Enter', { shiftKey: true }, field)
    await press('Enter', { isComposing: true }, field)
    await press('Enter', { repeat: true }, field)
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    await press('Enter', {}, field)
    expect(mocks.sendTaskFeedback).toHaveBeenCalledExactlyOnceWith(task.id, 'Darker blue')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('Save for later')
  })

  it('moves an unscoped draft into the last personal thread only on request, and back on Escape', async () => {
    const frame = frameOn(canvas.id, 'Spring')
    useStore.setState({
      canvas: { ...canvas, frames: [frame] },
      tasks: [
        { ...task, scope: { frameId: frame.id } },
        { ...task, id: 'later', queuedByUserId: 'bob', startedAt: 8 },
      ],
      feedback: [{ ...feedback, claimedBy: task.agentName, completedAt: 4, reply: 'Changed the color.' }],
    })
    await render()
    await type('Use a darker shade')
    const shortcut = 'Continue · Spring' + feedback.text
    await click(shortcut)
    expect(composer('Reply').value).toBe('Use a darker shade')
    await type('Keep the light type', composer('Reply'))
    await press('Escape', {}, composer('Reply'))
    expect(composer().value).toBe('Keep the light type')
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    await click(shortcut)
    await click('Send reply')
    expect(mocks.sendTaskFeedback).toHaveBeenCalledExactlyOnceWith(task.id, 'Keep the light type')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('')
    await type('Design a poster')
    await click('New task')
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      'Design a poster',
      ['doop'],
      [],
      undefined,
      undefined,
      {},
    )
  })

  it('never promotes an old conversation over pending or failed work, selection, files or references', async () => {
    useStore.setState({ feedback: [feedback] })
    await render()
    const offered = () => container.textContent?.includes('Continue conversation')
    expect(offered()).toBe(false)
    await act(async () => useStore.getState().upsertFeedback({ ...feedback, failedAt: 5 }))
    expect(offered()).toBe(false)
    await act(async () => useStore.getState().upsertFeedback({ ...feedback, completedAt: 6 }))
    expect(offered()).toBe(true)
    await act(async () =>
      useStore.setState({
        canvas: { ...canvas, frames: [frameOn(canvas.id, 'reference')] },
      }),
    )
    await act(async () => useStore.getState().select('reference'))
    expect(offered()).toBe(false)
    await click('Remove frame scope')
    await click('Add context')
    await choose('reference')
    await click('Close')
    expect(offered()).toBe(false)
    await click('Remove reference')
    expect(offered()).toBe(true)
    await pasteImages(10)
    expect(offered()).toBe(false)
  })

  it('checks the original connection on replies even when the new-task default is healthy', async () => {
    mocks.agentRunners.mockResolvedValue({
      default: 'openai-key',
      runners: [
        { provider: 'openai-key', name: 'OpenAI', model: 'gpt-5.4', models: [] },
        {
          provider: 'chatgpt',
          name: 'ChatGPT',
          email: 'alice@studio.example',
          model: 'gpt-5.4',
          models: [],
          signedOut: true,
        },
      ],
    })
    useStore.setState({ tasks: [{ ...task, runner: { provider: 'chatgpt', model: 'gpt-5.4-mini' } }] })
    await render()
    await click('Reply')
    await type('Use the short label', composer('Reply'))
    expect(container.textContent).toContain('alice@studio.example')
    expect(container.textContent).toContain('gpt-5.4-mini')
    expect(button('Send reply').disabled).toBe(true)
    await press('Enter', {}, composer('Reply'))
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    expect(composer('Reply').value).toBe('Use the short label')
    await click('Cancel reply')
    await type('A new task')
    expect(button('New task').disabled).toBe(false)
  })

  it('blocks duplicate sends while pending and keeps a failed reply for retry', async () => {
    let fail!: (error: Error) => void
    mocks.sendTaskFeedback.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    await render()
    await click('Reply')
    await type('  Tighten the spacing  ', composer('Reply'))
    const send = button('Send reply')
    await act(async () => send.click())
    await act(async () => send.click())
    await press('Enter', {}, composer('Reply'))
    expect(mocks.sendTaskFeedback).toHaveBeenCalledExactlyOnceWith(task.id, 'Tighten the spacing')
    expect(button('Cancel reply').disabled).toBe(true)
    await switchTab('activity')
    await act(async () => fail(new Error('Could not send feedback')))
    await switchTab('tasks')
    expect(container.querySelector('[role=alert]')?.textContent).toContain('try again')
    expect(composer('Reply').value.trim()).toBe('Tighten the spacing')
    await click('Send reply')
    expect(mocks.sendTaskFeedback).toHaveBeenCalledTimes(2)
    expect(mocks.sendTaskFeedback).toHaveBeenLastCalledWith(task.id, 'Tighten the spacing')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('')
  })

  it('keeps a disconnected thread from falling back to another account, preserving text on cancel', async () => {
    useStore.setState({ tasks: [{ ...task, runner: { provider: 'chatgpt', model: 'gpt-5.4' } }] })
    await render()
    await type('Keep the same illustration')
    await click('Continue conversation' + task.status)
    expect(container.textContent).toContain('original connection is unavailable')
    expect(container.textContent).toContain('ChatGPT · gpt-5.4')
    await press('Enter', {}, composer('Reply'))
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    await click('Cancel reply')
    expect(composer().value).toBe('Keep the same illustration')
    expect(button('New task').disabled).toBe(false)
  })

  it('keeps selection, attachments and the independent send separate from a harness reply', async () => {
    mocks.agentRunners.mockResolvedValue({
      default: 'openai-key',
      runners: [
        { provider: 'openai-key', name: 'OpenAI', model: 'gpt-5.4', models: [] },
        { provider: 'claude-local', name: 'Claude Plan', online: true, model: 'sonnet', models: [] },
      ],
    })
    useStore.setState({
      tasks: [{ ...task, runner: { provider: 'claude-local' } }],
      canvas: { ...canvas, frames: [frameOn(canvas.id, 'selected')] },
    })
    useStore.getState().select('selected')
    await render()
    await type('A new card')
    await pasteImages(10)
    await click('Reply')
    expect(container.querySelector('img[alt="page-0.png"]')).toBeNull()
    expect(container.querySelector('[aria-label="Remove frame scope"]')).toBeNull()
    await type('Keep the illustration, just calm the typography', composer('Reply'))
    mocks.sendTaskFeedback.mockResolvedValueOnce(feedback)
    await click('Send reply')
    expect(mocks.sendTaskFeedback).toHaveBeenCalledExactlyOnceWith(
      task.id,
      'Keep the illustration, just calm the typography',
    )
    expect(mocks.uploadImageFrames).not.toHaveBeenCalled()
    expect(useStore.getState().feedback).toEqual([feedback])
    expect(container.querySelector('img[alt="page-0.png"]')).toBeTruthy()
    expect(composer().value).toBe('A new card')
    // A second click at the same position now lands on the restored Send button.
    await act(async () => {
      button('Send').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
    })
    expect(mocks.addCard).not.toHaveBeenCalled()
    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      'A new card',
      ['doop'],
      [],
      { frameId: 'selected' },
      { provider: 'openai-key', model: 'gpt-5.4' },
      { scope: { frameId: 'selected' } },
    )
  })

  it('does not turn a reply into a new card if its target disappears', async () => {
    await render()
    await click('Reply')
    await type('Try again', composer('Reply'))
    await act(async () => useStore.getState().setTasks([]))
    await click('Send reply')
    expect(composer('Reply').value).toBe('Try again')
    expect(container.querySelector('[role=alert]')?.textContent).toContain('no longer available')
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    expect(mocks.addCard).not.toHaveBeenCalled()
    await click('Cancel reply')
  })

  it('keeps the reply for the requester when the task allowance is exhausted', async () => {
    const { ApiError } = await import('../src/lib/api')
    const limit = Object.assign(new ApiError(403, ''), { status: 403, body: { error: 'resident_limit' } })
    mocks.sendTaskFeedback.mockRejectedValueOnce(limit)
    await render()
    await click('Reply')
    await type('Try again', composer('Reply'))
    const version = useStore.getState().allowanceVersion
    await click('Send reply')
    expect(useStore.getState().limitWall).toBe(true)
    expect(useStore.getState().allowanceVersion).toBeGreaterThan(version)
    expect(composer('Reply').value).toBe('Try again')
    await click('Cancel reply')
  })

  it('retries failed feedback once by its own id and keeps a newer answer from the room', async () => {
    const failed = { ...feedback, claimedBy: 'Doop', failedAt: 4, failureReason: 'Interrupted' }
    useStore.setState({ feedback: [failed, { ...failed, id: 'other', fromUserId: 'bob' }] })
    let finish!: (value: TaskFeedback) => void
    mocks.retryTaskFeedback.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await render()
    const actions = container.querySelectorAll('section[aria-label="Chat with the agents"] button')
    expect(Array.from(actions, (action) => action.textContent)).toEqual(['Reply', 'Retry'])
    await click('Retry')
    await click('Retry')
    expect(mocks.retryTaskFeedback).toHaveBeenCalledExactlyOnceWith(feedback.id)
    expect(mocks.sendTaskFeedback).not.toHaveBeenCalled()
    await act(async () => {
      useStore.getState().upsertFeedback({ ...feedback, completedAt: 6, claimedBy: 'Doop', reply: 'Revised.' })
      finish(feedback)
    })
    expect(container.textContent).toContain('Revised.')
  })
})

describe('the Agents tab composer', () => {
  it('is docked in the tasks tab with its send button', async () => {
    await render()
    const send = Array.from(container.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'Send')
    expect(send).toBeTruthy()
    expect(send!.disabled).toBe(true) // nothing typed yet
    expect(composer().closest('[data-slot="panel-tab-panel"]')?.getAttribute('data-state')).toBe('active')
  })

  it('names the external agent in the prompt and send button', async () => {
    mocks.agentRunners.mockResolvedValue({
      default: 'claude-local',
      runners: [{ provider: 'claude-local', name: 'Claude Plan', model: 'sonnet', models: [] }],
    })
    await render()
    const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask Claude Code"]')
    expect(field?.placeholder).toContain('Claude Code')
    expect(container.querySelector('button[aria-label="Send"]')?.textContent).toBe('Ask Claude Code')
  })

  it('sends on Enter and keeps a ⇧Enter draft', async () => {
    await render()
    await type('a hero for the pricing page')
    await press('Enter', { shiftKey: true })
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('a hero for the pricing page')

    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledWith(
      'c1',
      'a hero for the pricing page',
      ['doop'],
      [],
      undefined,
      /* nothing connected: no pick, so the card runs on the default */
      undefined,
      {},
    )
    expect(composer().value).toBe('')
  })

  it('keeps the draft and explains that identical work is already in progress', async () => {
    mocks.addCard.mockResolvedValueOnce({ submission: 'existing' })
    await render()
    await type('a welcome screen')
    await press('Enter')
    expect(composer().value).toBe('a welcome screen')
    expect(useStore.getState().composerSend).toBeNull()
    expect(useStore.getState().notice?.text).toContain('already in the queue')
  })

  it('only clears a failed draft once its retry is accepted', async () => {
    mocks.addCard.mockResolvedValueOnce({ failedAt: 123, failureReason: 'No changes' })
    await render()
    await type('a welcome screen')
    await press('Enter')
    expect(composer().value).toBe('a welcome screen')
    expect(container.textContent).toContain('No changes')
    mocks.addCard.mockResolvedValueOnce({ submission: 'retry' })
    await press('Enter')
    expect(composer().value).toBe('')
    expect(useStore.getState().composerSend?.status).toBe('sent')
  })

  it('scopes the card to the selected frame', async () => {
    useStore.setState({
      canvas: {
        ...canvas,
        frames: [{ id: 'f1', canvasId: 'c1', name: 'Hero', x: 0, y: 0, width: 1, height: 1, html: '<p/>' }],
      } as unknown as Canvas,
    })
    /* after the canvas: a send above left a camera watch on the store, and
       the frame "arriving" through it flies the camera, which resets the
       selection */
    useStore.getState().select('f1')
    await render()
    await type('make it bolder')
    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledWith('c1', 'make it bolder', ['doop'], [], { frameId: 'f1' }, undefined, {
      scope: { frameId: 'f1' },
    })
  })

  it('scopes an element selection to its picked selectors and leaves the rest of the frame alone', async () => {
    useStore.setState({
      canvas: {
        ...canvas,
        frames: [{ ...frameOn(canvas.id, 'hero'), html: '<h1 id="heading">Hello</h1><p id="subtitle">Tondo</p>' }],
      },
    })
    useStore.getState().select('hero')
    useStore.getState().pickElements('hero', ['#heading', '#subtitle'])
    await render()
    await type('increase the font size')
    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledWith(
      canvas.id,
      'increase the font size',
      ['doop'],
      [],
      {
        frameId: 'hero',
        selector: '#subtitle',
        additionalTargets: [{ frameId: 'hero', selector: '#heading' }],
      },
      undefined,
      {
        scope: {
          frameId: 'hero',
          selector: '#subtitle',
          additionalTargets: [{ frameId: 'hero', selector: '#heading' }],
        },
      },
    )
  })

  it.each([
    { scope: 'a personal canvas', workspaceId: undefined },
    { scope: 'a workspace canvas', workspaceId: 'ws1' },
  ])('accepts a 100 MB screenshot on $scope and flags one byte over', async ({ workspaceId }) => {
    useStore.setState({ canvas: { ...canvas, workspaceId } })
    await render()
    const max = 100 * 1024 * 1024
    await pasteImages(max, max + 1)
    expect(container.querySelector('img[alt="page-0.png"]')).toBeTruthy()
    expect(container.querySelector('img[alt="page-1.png"]')).toBeNull()
    expect(container.textContent).toContain('“page-1.png” exceeds the 100 MB limit')
  })

  it('lets the server reassess a personal upload after a workspace upgrade without reloading', async () => {
    await render()
    await type('Match this reference')
    await pasteImages(30 * 1024 * 1024)
    mocks.uploadImageFrames.mockRejectedValueOnce(new Error('the limit is 25 MB on the Free plan'))
    await press('Enter')
    expect(container.textContent).toContain('the limit is 25 MB on the Free plan')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('Match this reference')
    expect(container.querySelector('img[alt="page-0.png"]')).toBeTruthy()

    // An admin added Alice to a paid workspace. The browser still has the Free plan cached.
    mocks.uploadImageFrames.mockResolvedValueOnce([frameOn(canvas.id, 'reference')])
    await press('Enter')
    expect(mocks.uploadImageFrames).toHaveBeenCalledTimes(2)
    expect(mocks.uploadImageFrames.mock.calls[1]?.[1][0]?.size).toBe(30 * 1024 * 1024)
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      'Match this reference',
      ['doop'],
      ['reference'],
      undefined,
      undefined,
      {},
    )
  })

  it('keeps the draft and attachment at 129 targets, then sends both at 128', async () => {
    const ids = Array.from({ length: 129 }, (_, i) => `frame-${i}`)
    useStore.setState({ canvas: { ...canvas, frames: ids.map((id) => frameOn(canvas.id, id)) } })
    useStore.getState().selectMany(ids)
    await render()
    const draft = 'Match these frames to the reference'
    await type(draft)
    const reference = new File(['reference'], 'reference.png', { type: 'image/png' })
    const clipboard = new DataTransfer()
    clipboard.items.add(reference)
    await act(async () => {
      composer().dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true }))
    })

    await press('Enter')
    expect(mocks.uploadImageFrames).not.toHaveBeenCalled()
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Select up to 128 targets per prompt.')
    expect(composer().value).toBe(draft)
    expect(container.querySelector('img[alt="reference.png"]')).toBeTruthy()

    const allowed = ids.slice(0, 128)
    await act(async () => useStore.getState().selectMany(allowed))
    mocks.uploadImageFrames.mockResolvedValueOnce([frameOn(canvas.id, 'reference-frame')])
    await press('Enter')
    expect(mocks.uploadImageFrames).toHaveBeenCalledExactlyOnceWith(canvas.id, [reference], expect.anything())
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      draft,
      ['doop'],
      ['reference-frame'],
      { frameId: allowed.at(-1), additionalTargets: allowed.slice(0, -1).map((frameId) => ({ frameId })) },
      undefined,
      { scope: { frameId: allowed.at(-1), additionalTargets: allowed.slice(0, -1).map((frameId) => ({ frameId })) } },
    )
  })

  it('offers creation prompts on an empty page without sending', async () => {
    await render()
    await click('Design a landing page')
    expect(composer().value).toBe('Design a landing page')
    expect(mocks.addCard).not.toHaveBeenCalled()
  })

  it('offers editable suggestions for each selection without dispatching', async () => {
    const hero = {
      ...frameOn(canvas.id, 'hero'),
      html: '<button id="buy">Buy</button><h1 id="title">Hero</h1><img id="photo">',
    }
    useStore.setState({ canvas: { ...canvas, frames: [hero] } })
    await render()
    await type('Keep the green background')
    await click('Edit hero')
    expect(useStore.getState().selectedId).toBeNull()
    expect(useStore.getState().orbitDraft?.context.scope).toEqual({ frameId: 'hero' })
    expect(document.activeElement).toBe(composer())
    expect(button('Adapt for mobile')).toBeTruthy()
    const pick = (...selectors: string[]) => act(async () => useStore.getState().pickElements('hero', selectors))
    await pick('#buy')
    await click('Clarify the button label')
    expect(composer().value).toBe('Keep the green background\nClarify the button label')
    await pick('#title')
    expect(button('Shorten this text')).toBeTruthy()
    await pick('#photo')
    expect(button('Improve the crop')).toBeTruthy()
    await pick('#title', '#buy')
    expect(button('Align the selection')).toBeTruthy()
    await click('Remove element scope')
    expect(button('Clarify the button label')).toBeTruthy()
    expect(useStore.getState().selectedElements).toEqual(['#title', '#buy'])
    await type('Make it shorter')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(mocks.copyCanvasPrompt).not.toHaveBeenCalled()
  })

  it('orients an unselected brief on the page in view when copied or submitted', async () => {
    const pages = [
      { id: 'c1:page1', name: 'Current' },
      { id: 'other', name: 'Alternative' },
    ]
    useStore.setState({ canvas: { ...canvas, pages }, activePageId: 'other' })
    const task = 'Keep the illustration on this page'
    await render()
    await type(task)
    await click('Copy for Codex')
    expect(mocks.copyCanvasPrompt).toHaveBeenCalledExactlyOnceWith(canvas.id, [], expect.any(Function), {
      task,
      viewingPageId: 'other',
    })
    act(() => useStore.setState({ activePageId: 'c1:page1' }))
    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(canvas.id, task, ['doop'], [], undefined, undefined, {
      viewingPageId: 'c1:page1',
    })
    expect(useStore.getState().selectedIds).toEqual([])
  })

  it('copies and sends the same explicitly selected context while preserving the original canvas selection', async () => {
    const frames = ['first', 'middle', 'last', 'reference'].map((id) => frameOn(canvas.id, id))
    const image = {
      ...frameOn(canvas.id, 'photo'),
      html: '<body data-tondo-canvas-element="true"><img src="pic"></body>',
    }
    useStore.setState({
      canvas: {
        ...canvas,
        frames: [...frames, image],
        guidelines: [{ name: 'type', title: 'Type scale', markdown: 'Body', updatedAt: 10, updatedBy: 'Bob' }],
      },
    })
    useStore.getState().selectMany(['first', 'middle', 'last'])
    mocks.frameVersions.mockResolvedValueOnce([
      {
        id: 'version1',
        frameId: 'reference',
        canvasId: canvas.id,
        width: 1,
        height: 1,
        savedBy: 'Me',
        savedAt: 1,
        htmlBytes: 10,
      },
    ])
    await render()
    await type('Match the spacing')
    await click('Remove frame scope')
    await click('Add context')
    for (const label of [
      'Project instructions',
      'Organization instructions',
      'Active brand · guidelines and tokens',
      'Type scale',
      'photo',
      'reference',
    ])
      await choose(label)
    await click('“reference” — version history')
    const versionLabel = document.querySelector('[data-slot=modal] label')!.textContent!
    expect(versionLabel).toContain('Me')
    await choose(versionLabel)
    await click('Close')
    await click('Remove Organization instructions')
    await switchTab('activity')
    await switchTab('tasks')
    const scope = { frameId: 'last', additionalTargets: [{ frameId: 'middle' }] }
    const references = [
      { kind: 'project' },
      { kind: 'brand' },
      { kind: 'guideline', name: 'type' },
      { kind: 'image', frameId: 'photo' },
      { kind: 'frame', frameId: 'reference' },
      { kind: 'version', frameId: 'reference', versionId: 'version1' },
    ]
    await click('Copy for Codex')
    expect(mocks.copyCanvasPrompt).toHaveBeenCalledExactlyOnceWith(canvas.id, [], expect.any(Function), {
      task: 'Match the spacing',
      scope,
      references,
    })
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(composer().value).toBe('Match the spacing')
    expect(useStore.getState().selectedIds).toEqual(['first', 'middle', 'last'])
    // Navigate to Files and back with a bare canvas URL before sending.
    const open = useStore.getState().canvas
    await act(async () => root.unmount())
    container.remove()
    useStore.getState().setCanvas(null)
    useStore.getState().select(null)
    useStore.getState().setCanvas(open)
    await render()
    expect(useStore.getState().selectedIds).toEqual([])
    expect(composer().value).toBe('Match the spacing')
    await press('Enter')
    expect(mocks.addCard).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      'Match the spacing',
      ['doop'],
      [],
      scope,
      undefined,
      { scope, references },
    )
    expect(useStore.getState().orbitDraft?.context.references).toBeUndefined()
    expect(composer().value).toBe('')
  })

  it('keeps task instructions local, honors edit permission and requires explicit shared save and removal', async () => {
    await render()
    await type('Improve this')
    await click('Add context')
    await click('Instructions for this task')
    const editor = () => document.querySelector<HTMLTextAreaElement>('[data-slot=modal] textarea')!
    await type('Keep it short', editor())
    await click('Add to draft')
    expect(composer().value).toBe('Improve this\nKeep it short')
    await click('Add context')
    await click('Details')
    expect(editor().readOnly).toBe(true)
    expect(editor().value).toBe('Use our brand')
    expect(document.querySelector('[data-slot=modal]')?.textContent).not.toContain('Save for everyone')
    await click('Back')
    await click('Edit')
    await type('Always use grid', editor())
    expect(mocks.saveOrbitInstructions).not.toHaveBeenCalled()
    mocks.saveOrbitInstructions.mockResolvedValueOnce({ project: { text: 'Always use grid', canEdit: true } })
    await click('Save for everyone')
    expect(mocks.saveOrbitInstructions).toHaveBeenCalledExactlyOnceWith(canvas.id, 'project', 'Always use grid', null)
    await choose('Project instructions')
    await click('Edit')
    await click('Clear text')
    expect(mocks.saveOrbitInstructions).toHaveBeenCalledTimes(1)
    mocks.saveOrbitInstructions.mockResolvedValueOnce({ project: { text: '', canEdit: true } })
    await click('Remove for everyone')
    expect(mocks.saveOrbitInstructions).toHaveBeenLastCalledWith(canvas.id, 'project', '', null)
    expect(useStore.getState().orbitDraft?.context.references).toEqual([])
    expect(mocks.addCard).not.toHaveBeenCalled()
  })

  it('blocks stale targets on both paths until they are explicitly dismissed', async () => {
    const hero = { ...frameOn(canvas.id, 'hero'), html: '<p id="title">Old</p>', updatedAt: 1 }
    useStore.setState({ canvas: { ...canvas, frames: [hero] } })
    useStore.getState().select('hero')
    useStore.getState().pickElements('hero', ['#title'])
    await render()
    await type('Change only this')
    await act(async () =>
      useStore.setState({ canvas: { ...canvas, frames: [{ ...hero, updatedAt: 2, html: '<p id="title">New</p>' }] } }),
    )
    await click('Copy for Codex')
    await press('Enter')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(mocks.copyCanvasPrompt).not.toHaveBeenCalled()
    expect(composer().value).toBe('Change only this')
    expect(container.textContent).toContain('out of date')
    await click('Remove element scope')
    await click('Copy for Codex')
    expect(mocks.copyCanvasPrompt).toHaveBeenCalledOnce()
  })

  it('requires an explicit upload and a second action to copy a local file', async () => {
    await render()
    await type('Use this photo')
    await pasteImages(10)
    expect(button('Copy for Codex').disabled).toBe(true)
    expect(mocks.uploadImageFrames).not.toHaveBeenCalled()
    mocks.uploadImageFrames.mockResolvedValueOnce([{ ...frameOn(canvas.id, 'local'), html: '<img>' }])
    await click('Upload to canvas before copying')
    expect(mocks.uploadImageFrames).toHaveBeenCalledOnce()
    expect(mocks.copyCanvasPrompt).not.toHaveBeenCalled()
    await click('Copy for Codex')
    expect(mocks.copyCanvasPrompt).toHaveBeenCalledExactlyOnceWith(canvas.id, [], expect.any(Function), {
      task: 'Use this photo',
      references: [{ kind: 'image', frameId: 'local' }],
    })
    expect(mocks.addCard).not.toHaveBeenCalled()
  })

  it('isolates pending uploads and references when the canvas changes', async () => {
    await render()
    await type('First canvas')
    await click('Add context')
    await choose('Project instructions')
    await click('Close')
    await pasteImages(10)
    let finish!: (frames: Canvas['frames']) => void
    mocks.uploadImageFrames.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await click('Upload to canvas before copying')
    await act(async () => {
      useStore.getState().setCanvas({ ...canvas, id: 'c2' })
      root.render(
        <TooltipProvider>
          <ActivityPanel canvasId="c2" onClose={() => {}} />
        </TooltipProvider>,
      )
    })
    await act(async () => finish([frameOn(canvas.id, 'old-image')]))
    expect(composer().value).toBe('')
    expect(container.querySelector('img[alt="page-0.png"]')).toBeNull()
    expect(useStore.getState().canvas?.frames).toEqual([])
    expect(useStore.getState().orbitDraft?.context.references).toBeUndefined()
    expect(useStore.getState().composerDrafts[canvas.id]).toBe('First canvas')
    expect(mocks.copyCanvasPrompt).not.toHaveBeenCalled()
  })

  it('keeps a long draft intact instead of sending a truncated task', async () => {
    await render()
    const draft = 'A'.repeat(4001)
    await type(draft)
    await press('Enter')
    expect(composer().value).toBe(draft)
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Shorten the task')
  })

  it('keeps unsaved organization text after a denied save and sends nothing', async () => {
    useStore.setState({ canvas: { ...canvas, workspaceId: 'studio' } })
    mocks.orbitInstructions.mockResolvedValueOnce({
      project: { text: 'Mobile', canEdit: false },
      organization: { text: 'Previous', canEdit: true },
    })
    mocks.saveOrbitInstructions.mockRejectedValueOnce(new Error('Forbidden'))
    await render()
    await click('Add context')
    await click('Edit')
    const editor = document.querySelector<HTMLTextAreaElement>('[data-slot=modal] textarea')!
    expect(editor.value).toBe('Previous')
    await type('New rules', editor)
    await click('Save for everyone')
    expect(mocks.saveOrbitInstructions).toHaveBeenCalledExactlyOnceWith(
      canvas.id,
      'organization',
      'New rules',
      'studio',
    )
    expect(editor.value).toBe('New rules')
    expect(document.querySelector('[data-slot=modal]')?.textContent).toContain('save failed')
    expect(composer().value).toBe('')
    expect(mocks.addCard).not.toHaveBeenCalled()
  })

  it('takes the keyboard on a focus request', async () => {
    await render()
    expect(document.activeElement).not.toBe(composer())
    await act(async () => useStore.getState().requestComposerFocus())
    expect(document.activeElement).toBe(composer())
  })

  it('is not in the other tabs', async () => {
    useStore.setState({ panelTab: 'activity' })
    await render()
    expect(container.querySelector('textarea[aria-label="Ask Orbit"]')).toBeNull()
  })

  it('keeps the draft across a tab switch, per canvas', async () => {
    await render()
    await type('half a thought')
    await switchTab('activity')
    expect(container.querySelector('textarea')).toBeNull()
    await switchTab('tasks')
    expect(composer().value).toBe('half a thought')
    expect(useStore.getState().composerDrafts).toEqual({ c1: 'half a thought' })
  })

  it('still reports a send that failed while another tab was open', async () => {
    let fail!: (err: Error) => void
    mocks.addCard.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    await render()
    await type('a footer')
    await press('Enter')
    expect(composer().disabled).toBe(true) // in flight

    await switchTab('activity')
    await act(async () => fail(new Error('upload failed')))
    await switchTab('tasks')
    expect(container.textContent).toContain('upload failed')
    expect(composer().value).toBe('a footer') // the draft is there for a retry
    expect(composer().disabled).toBe(false)

    /* touching the draft takes the failure down */
    await type('a footer, retried')
    expect(container.textContent).not.toContain('upload failed')
  })

  it.each(['endedAt', 'failedAt'])(
    'shows an accepted card before the room and releases the camera on %s',
    async (field) => {
      const card = {
        id: 'queued',
        status: 'Shorten the headline',
        startedAt: 1,
        agentName: '',
        color: '#000',
        queuedBy: 'Alice',
        queuedByUserId: 'alice',
      }
      mocks.addCard.mockResolvedValueOnce(card)
      await render()
      await type(card.status)
      await press('Enter')
      expect(container.textContent).toContain('Waiting for an agent')
      await act(async () => useStore.getState().setConnected(false))
      expect(container.textContent).toContain('Reconnecting to the canvas')
      await act(async () => useStore.getState().setConnected(true))
      expect(container.textContent).toContain('Waiting for an agent')
      await act(async () => useStore.getState().upsertTask({ ...card, [field]: 2 }))
      await act(async () => useStore.getState().upsertFrame(frameOn(canvas.id, 'someone-else')))
      expect(useStore.getState().flyTo).toBeNull()
    },
  )

  it('never rolls a finished task back to queued when the room won the race', async () => {
    const card = {
      id: 'early',
      status: 'Remove the footer',
      startedAt: 1,
      agentName: 'Doop',
      color: '#000',
      queuedBy: 'Alice',
      queuedByUserId: 'alice',
    }
    mocks.addCard.mockImplementationOnce(async () => {
      useStore.getState().upsertTask({ ...card, endedAt: 2, reply: 'Removed the footer.' })
      return card
    })
    await render()
    await type(card.status)
    await press('Enter')
    expect(container.textContent).toContain('Removed the footer.')
    expect(useStore.getState().tasks).toHaveLength(1)
  })

  const designCard = {
    id: 'design',
    status: 'a hero',
    queuedBy: 'Alice',
    agentName: 'Doop',
    color: '#333',
    startedAt: 1,
    frameIds: ['delivered'],
  }

  it('makes room for phone chat without hiding frame shortcuts', async () => {
    await render('inline')
    expect(button('Design a landing page')).toBeTruthy()
    await act(async () => useStore.setState({ tasks: [{ ...designCard, frameIds: [] }] }))
    expect(container.textContent).not.toContain('Design a landing page')
    await act(async () => useStore.getState().upsertFrame(frameOn(canvas.id, 'hero')))
    expect(button('Edit hero')).toBeTruthy()
  })

  it('flies the camera to the first new frame on this canvas only', async () => {
    mocks.addCard.mockResolvedValueOnce(designCard)
    await render()
    await type('a hero')
    await press('Enter')
    expect(useStore.getState().flyTo).toBeNull()

    /* another canvas opened before the agent delivered: its frames are not
       deliverables, and the watch is over */
    useStore.setState({ canvas: null })
    useStore.setState({ canvas: { ...canvas, id: 'c2', frames: [frameOn('c2', 'elsewhere')] } as Canvas })
    expect(useStore.getState().flyTo).toBeNull()
    useStore.setState({ canvas: { ...canvas, frames: [frameOn('c1', 'delivered')] } as Canvas })
    expect(useStore.getState().flyTo).toBeNull()
  })

  it('leaves the reviewer in place when a frame arrives after they open a thread', async () => {
    mocks.addCard.mockResolvedValueOnce(designCard)
    await render()
    await type('a hero')
    await press('Enter')
    act(() => useStore.getState().setOpenCommentThread('feedback'))
    act(() => useStore.getState().setOpenCommentThread(null))
    act(() => useStore.getState().upsertFrame(frameOn(canvas.id, 'delivered')))
    expect(useStore.getState().flyTo).toBeNull()
  })

  it('flies the camera to the first new frame after a send', async () => {
    mocks.addCard.mockResolvedValueOnce(designCard)
    await render()
    await type('a hero')
    await press('Enter')
    useStore.setState({ canvas: null }) // a reconnect, not a navigation
    useStore.setState({ canvas: { ...canvas, frames: [frameOn('c1', 'delivered')] } as Canvas })
    expect(useStore.getState().flyTo).toMatchObject({ frameId: 'delivered' })
  })

  it('leaves the camera alone after a manual zoom on the stage', async () => {
    const { flyToNextFrame } = await import('../src/lib/composerFlight')
    useStore.setState({ canvas, tasks: [designCard] })
    flyToNextFrame(canvas.id, designCard.id, [])
    const stage = document.createElement('div')
    stage.className = 'stage'
    document.body.append(stage)
    stage.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 10 }))
    stage.remove()
    useStore.getState().upsertFrame(frameOn(canvas.id, 'delivered'))
    expect(useStore.getState().flyTo).toBeNull()
  })

  it('waits for a slow Home card, including a task update after the frame, and skips unrelated work', async () => {
    const { flyToNextFrame } = await import('../src/lib/composerFlight')
    vi.useFakeTimers()
    try {
      useStore.setState({ canvas: null })
      flyToNextFrame(canvas.id, designCard.id, [])
      useStore.setState({ canvas, tasks: [{ ...designCard, frameIds: [] }] })
      vi.advanceTimersByTime(237_000)
      useStore.getState().upsertFrame(frameOn(canvas.id, 'collaborator'))
      useStore.getState().upsertFrame(frameOn(canvas.id, 'delivered'))
      expect(useStore.getState().flyTo).toBeNull()
      useStore.getState().upsertTask(designCard)
      expect(useStore.getState().flyTo).toMatchObject({ frameId: 'delivered' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets an operator-managed installation recover a failed refresh without a picker', async () => {
    mocks.agentRunners.mockResolvedValue({ default: 'gemini-cloud', runners: [] })
    await render()
    await type('Keep the caption on one line', composer('Ask Gemini CLI'))
    mocks.agentRunners.mockRejectedValueOnce(new Error('offline'))
    await act(async () => useStore.getState().allowanceChanged())
    expect(button('Send').disabled).toBe(true)
    await click('Check again')
    expect(button('Send').disabled).toBe(false)
    expect(composer('Ask Gemini CLI').value).toBe('Keep the caption on one line')
  })

  it('never sends on the default when loading connections failed', async () => {
    mocks.agentRunners.mockRejectedValueOnce(new Error('offline'))
    await render()
    await type('Try the smaller caption')
    expect(button('Send').disabled).toBe(true)
    await press('Enter')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Couldn’t load connections')
    expect(composer().value).toBe('Try the smaller caption')
  })

  it('offers the reconnect when the picked connection is signed out', async () => {
    mocks.agentRunners.mockImplementation(() =>
      Promise.resolve({
        runners: [{ provider: 'chatgpt', name: 'ChatGPT', model: 'gpt-6.2-sol', models: [], signedOut: true }],
        default: 'chatgpt',
      }),
    )
    await render()
    await type('Keep the header')
    await pasteImages(20)
    await press('Enter')
    expect(mocks.addCard).not.toHaveBeenCalled()
    expect(mocks.uploadImageFrames).not.toHaveBeenCalled()
    expect(button('Send').disabled).toBe(true)
    expect(composer().value).toBe('Keep the header')
    expect(container.textContent).toContain('Your ChatGPT sign-in expired')
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Reconnect')).toBe(true)
  })
})
