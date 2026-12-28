// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentRunners } from '../shared/agentRunner.ts'
const mocks = vi.hoisted(() => ({ runners: vi.fn(), models: vi.fn(), accounts: vi.fn(), capture: vi.fn() }))
vi.mock('../src/lib/api', () => ({
  api: { agentRunners: mocks.runners, agentModels: mocks.models, modelAccounts: mocks.accounts },
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: mocks.capture } }))
vi.mock('../src/lib/navigate', () => ({ navigate: vi.fn() }))
import { ModelPicker } from '../src/components/ModelPicker'
import { currentRunnerPick, RUNNER_PICK_KEY, useRunnerPick } from '../src/lib/runnerPick'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* Both connections at once: the shape the feedback came from, where the
   old picker showed only the GPT list while the Plan ran the task. */
const both: AgentRunners = {
  runners: [
    {
      provider: 'claude-local',
      name: 'Claude Plan',
      online: true,
      model: 'sonnet',
      models: [
        { id: 'opus', name: 'Opus', blurb: 'the big one' },
        { id: 'sonnet', name: 'Sonnet', blurb: 'the everyday one' },
      ],
      efforts: [
        { id: 'medium', name: 'Medium', blurb: '' },
        { id: 'max', name: 'Max', blurb: '' },
      ],
    },
    {
      provider: 'chatgpt',
      name: 'ChatGPT',
      email: 'alice@example.com',
      model: 'gpt-5.6-terra',
      effort: 'medium',
      models: [{ id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', blurb: 'the workhorse' }],
      efforts: [{ id: 'medium', name: 'Medium', blurb: '' }],
    },
  ],
  default: 'claude-local',
}

let root: Root
let container: HTMLDivElement
const trigger = () => container.querySelector('button')!
const open = () =>
  act(async () => {
    /* Radix opens a menu on pointerdown, not click */
    trigger().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
  })
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.startsWith(label))
const pickItem = (label: string) =>
  act(async () => {
    const item = radio(label)!
    item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    item.click()
  })
const settle = () => act(async () => {})

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  useRunnerPick.setState({ stored: null, runners: null })
  mocks.runners.mockResolvedValue(both)
  mocks.models.mockResolvedValue({ models: [], live: false })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('shows the default connection’s model on the trigger and every connection in the menu', async () => {
  await act(async () => root.render(<ModelPicker />))
  await settle()
  expect(trigger().textContent).toBe('SonnetClaude Code')
  expect(trigger().getAttribute('aria-label')).toBe('Model: Claude Code · Sonnet')
  await open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('Orbit models')
  expect(text).toContain('External agents')
  expect(text).toContain('Claude Code')
  expect(text).toContain('ChatGPT')
  expect(text).toContain('alice@example.com')
  expect(trigger().outerHTML).not.toContain('alice@example.com')
  expect(text).not.toContain('· default')
  expect(radio('Opus')).toBeTruthy()
  expect(radio('GPT-5.6 Terra')).toBeTruthy()
  expect(radio('Sonnet')?.getAttribute('aria-checked')).toBe('true')
})

it('sends the next task to the picked connection and remembers it in this browser', async () => {
  await act(async () => root.render(<ModelPicker />))
  await settle()
  await open()
  await pickItem('GPT-5.6 Terra')
  expect(trigger().textContent).toBe('GPT-5.6 TerraChatGPT · Medium')
  expect(trigger().getAttribute('aria-label')).toBe('Model: ChatGPT · GPT-5.6 Terra · Medium')
  expect(document.body.textContent).not.toContain('alice@example.com')
  expect(currentRunnerPick()).toEqual({ provider: 'chatgpt', model: 'gpt-5.6-terra', effort: 'medium' })
  expect(JSON.parse(localStorage.getItem(RUNNER_PICK_KEY)!)).toEqual({
    provider: 'chatgpt',
    model: 'gpt-5.6-terra',
    effort: 'medium',
  })
  expect(mocks.capture).toHaveBeenCalledWith('agent_runner_picked', {
    provider: 'chatgpt',
    model: 'gpt-5.6-terra',
    via: 'composer',
  })
})

it('keeps a stored pick for the Plan with its effort, and shows the dial', async () => {
  useRunnerPick.setState({ stored: { provider: 'claude-local', model: 'opus', effort: 'max' } })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  expect(trigger().textContent).toBe('OpusClaude Code · Max')
  expect(trigger().getAttribute('aria-label')).toBe('Model: Claude Code · Opus · Max')
  expect(currentRunnerPick()).toEqual({ provider: 'claude-local', model: 'opus', effort: 'max' })
  await open()
  /* effort is a stepped slider under the models, naming its level */
  const slider = document.querySelector<HTMLInputElement>('input[type="range"][aria-label="Reasoning effort"]')
  expect(slider?.getAttribute('aria-valuetext')).toBe('Max')
})

it('falls back to the default when the stored connection is gone', async () => {
  useRunnerPick.setState({ stored: { provider: 'chatgpt', model: 'gpt-5.6-terra' } })
  mocks.runners.mockResolvedValue({ runners: [both.runners[0]!], default: 'claude-local' })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  expect(trigger().textContent).toBe('SonnetClaude Code')
  expect(currentRunnerPick()).toEqual({ provider: 'claude-local', model: 'sonnet' })
  await open()
  expect(document.body.textContent).toContain('Your last connection is unavailable. Using Claude Code.')
  await pickItem('Sonnet')
  await open()
  expect(document.body.textContent).not.toContain('Your last connection is unavailable')
})

it('says so with nothing connected, and carries no pick', async () => {
  mocks.runners.mockResolvedValue({ runners: [] })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  expect(trigger().textContent).toBe('Orbit')
  // Only the menu chevron. The platform mark is not an agent or a provider.
  expect(trigger().querySelectorAll('svg')).toHaveLength(1)
  expect(currentRunnerPick()).toBeUndefined()
  await open()
  expect(document.body.textContent).toContain('Nothing connected yet')
  expect(document.body.textContent).toContain('Connect an agent or model…')
})

it('switches effort choices with the composer model, including none', async () => {
  mocks.runners.mockResolvedValue({
    default: 'mistral-sub',
    runners: [
      {
        provider: 'mistral-sub',
        name: 'Le Chat',
        model: 'large',
        effort: 'medium',
        models: [
          { id: 'large', name: 'Large', blurb: '', efforts: ['low', 'medium', 'high'] },
          { id: 'text', name: 'Text model', blurb: '', efforts: ['none', 'high'] },
          { id: 'plain', name: 'Plain model', blurb: '', efforts: [] },
        ],
        efforts: [
          { id: 'low', name: 'Low', blurb: '' },
          { id: 'medium', name: 'Medium', blurb: '' },
          { id: 'high', name: 'High', blurb: '' },
        ],
      },
    ],
  })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  await open()
  await pickItem('Text model')
  expect(currentRunnerPick()).toEqual({ provider: 'mistral-sub', model: 'text', effort: 'high' })
  await open()
  const slider = document.querySelector<HTMLInputElement>('input[type="range"][aria-label="Reasoning effort"]')!
  expect(slider.max).toBe('1')
  expect(slider.getAttribute('aria-valuetext')).toBe('High')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(slider, '0')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    slider.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))
  expect(currentRunnerPick()).toEqual({ provider: 'mistral-sub', model: 'text', effort: 'none' })
  await pickItem('Plain model')
  expect(currentRunnerPick()).toEqual({ provider: 'mistral-sub', model: 'plain' })
  await open()
  expect(document.querySelector('input[type="range"][aria-label="Reasoning effort"]')).toBeNull()
})

it('uses a refreshed catalog’s effort metadata for newly listed models and submitted picks', async () => {
  mocks.runners.mockResolvedValue({
    default: 'mistral-sub',
    runners: [
      {
        provider: 'mistral-sub',
        name: 'Le Chat',
        model: 'large',
        effort: 'medium',
        models: [{ id: 'large', name: 'Large', blurb: '', efforts: ['low', 'medium', 'high'] }],
        efforts: [{ id: 'medium', name: 'Medium', blurb: '' }],
      },
    ],
  })
  mocks.models.mockResolvedValue({
    live: true,
    models: [
      { id: 'large', name: 'Large', blurb: '', efforts: ['low', 'medium', 'high'] },
      { id: 'new-model', name: 'New model', blurb: '', efforts: ['none'] },
    ],
  })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  await open()
  await settle()
  await pickItem('New model')
  expect(currentRunnerPick()).toEqual({ provider: 'mistral-sub', model: 'new-model', effort: 'none' })
  await open()
  const slider = document.querySelector<HTMLInputElement>('input[type="range"][aria-label="Reasoning effort"]')!
  expect(slider.max).toBe('0')
  expect(slider.getAttribute('aria-valuetext')).toBe('None')
})

it('ignores a previous sign-in’s pending catalog after reconnection', async () => {
  const { useStore } = await import('../src/lib/store')
  const runner = {
    provider: 'mistral-sub',
    name: 'Le Chat',
    model: 'large',
    models: [{ id: 'large', name: 'Large', blurb: '' }],
  }
  mocks.runners.mockResolvedValue({ default: 'mistral-sub', runners: [runner] })
  let finishOld!: (value: unknown) => void
  mocks.models
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve
      }),
    )
    .mockResolvedValue({
      live: true,
      models: [{ id: 'new-account', name: 'New account model', blurb: '', efforts: ['none'] }],
    })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  await open()
  expect(mocks.models).toHaveBeenCalledOnce()
  await act(async () => useStore.setState((state) => ({ allowanceVersion: state.allowanceVersion + 1 })))
  await settle()
  expect(mocks.models).toHaveBeenCalledTimes(2)
  await act(async () => finishOld({ live: true, models: [{ id: 'old-account', name: 'Old model', blurb: '' }] }))
  expect(useRunnerPick.getState().runners?.runners[0]?.models.map((m) => m.id)).toEqual(['new-account'])
  expect(radio('Old model')).toBeUndefined()
})

it('shows the operator-managed cloud harness without offering an ineffective model choice', async () => {
  mocks.runners.mockResolvedValue({ ...both, default: 'gemini-cloud' })
  await act(async () => root.render(<ModelPicker />))
  await settle()
  expect(container.textContent).toBe('Gemini CLI')
  expect(trigger()).toBeNull()
  expect(currentRunnerPick()).toBeUndefined()
})

const menuAction = (label: string) =>
  act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.includes(label),
    )
    item!.click()
  })

it('recovers from a failed connection check without reporting an empty account or dropping the pick', async () => {
  useRunnerPick.setState({ stored: { provider: 'chatgpt', model: 'gpt-5.6-terra' } })
  mocks.runners.mockRejectedValueOnce(new Error('offline'))
  await act(async () => root.render(<ModelPicker />))
  expect(trigger().disabled).toBe(false)
  await open()
  expect(document.body.textContent).toContain('Couldn’t load connections')
  expect(document.body.textContent).not.toContain('Nothing connected')
  await menuAction('Try again')
  expect(mocks.runners).toHaveBeenCalledTimes(2)
  expect(radio('GPT-5.6 Terra')?.getAttribute('aria-checked')).toBe('true')
  expect(currentRunnerPick()?.provider).toBe('chatgpt')
})

it('keeps stale accounts unavailable until a retry succeeds', async () => {
  useRunnerPick.setState({ runners: both })
  let finish!: (result: AgentRunners) => void
  const retry = new Promise<AgentRunners>((resolve) => {
    finish = resolve
  })
  mocks.runners.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(retry)
  await act(async () => root.render(<ModelPicker />))
  await open()
  await menuAction('Try again')
  expect(document.body.textContent).toContain('Loading…')
  expect(radio('Sonnet')).toBeUndefined()
  await act(async () => finish(both))
  expect(radio('Sonnet')?.getAttribute('aria-checked')).toBe('true')
})

it('keeps an expired sign-in until an explicit switch, even with the same model on a second account', async () => {
  const chat = both.runners[1]!
  mocks.runners.mockResolvedValue({
    default: 'chatgpt',
    runners: [
      { ...chat, signedOut: true },
      { ...chat, provider: 'openai-key', name: 'OpenAI', email: undefined },
    ],
  })
  await act(async () => root.render(<ModelPicker />))
  expect(trigger().textContent).toContain('Signed out')
  await open()
  expect(mocks.models).not.toHaveBeenCalled()
  expect(currentRunnerPick()?.provider).toBe('chatgpt')
  expect(document.body.textContent).toContain('Reconnect ChatGPT')
  expect(document.querySelectorAll('[role=menuitemradio]')).toHaveLength(1)
  expect(radio('GPT-5.6 Terra')?.getAttribute('aria-label')).toBe('GPT-5.6 Terra · OpenAI')
  expect(document.querySelector('input[type=range]')).toBeNull()
  await pickItem('GPT-5.6 Terra')
  expect(currentRunnerPick()?.provider).toBe('openai-key')
  expect(trigger().textContent).toContain('OpenAI')
})

it('retries setup in place and shows only the expired account, without other account controls', async () => {
  const chat = both.runners[1]!
  mocks.runners.mockResolvedValue({ default: 'chatgpt', runners: [{ ...chat, signedOut: true }] })
  mocks.accounts.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    accounts: [
      { kind: 'chatgpt', enabled: true, signedOut: true, email: chat.email },
      { kind: 'openai-key', enabled: true },
    ],
    menus: { chatgpt: chat.models },
  })
  await act(async () => root.render(<ModelPicker />))
  await open()
  await menuAction('Reconnect ChatGPT')
  const modal = document.querySelector('[role=dialog]')!
  expect(modal.textContent).toContain('Couldn’t load connections')
  const button = (label: string) => [...modal.querySelectorAll('button')].find((b) => b.textContent === label)
  await act(async () => button('Try again')!.click())
  expect(modal.textContent).toContain('alice@example.com')
  expect(button('Reconnect')).toBeDefined()
  expect(modal.textContent).not.toContain('OpenAI API key')
  expect(modal.querySelector('[role=switch]')).toBeNull()
  expect(mocks.models).not.toHaveBeenCalled()
})

it('allows queueing for an offline desktop and rechecking it without changing providers', async () => {
  mocks.runners.mockResolvedValueOnce({ ...both, runners: [{ ...both.runners[0]!, online: false }, both.runners[1]!] })
  await act(async () => root.render(<ModelPicker />))
  expect(trigger().textContent).toContain('Offline')
  await open()
  expect(document.body.textContent).toContain('Tasks wait')
  expect(radio('Sonnet')?.getAttribute('aria-checked')).toBe('true')
  await menuAction('Check again')
  expect(document.body.textContent).toContain('Online')
  expect(currentRunnerPick()?.provider).toBe('claude-local')
  expect(localStorage.getItem(RUNNER_PICK_KEY)).toBeNull()
})

it('keeps an unlisted model visible and retries a failed catalog without changing the saved pick', async () => {
  useRunnerPick.setState({ stored: { provider: 'chatgpt', model: 'new-id' } })
  mocks.models
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValue({ live: true, models: [{ id: 'new-id', name: 'New model', blurb: '' }] })
  await act(async () => root.render(<ModelPicker />))
  await open()
  expect(document.body.textContent).toContain('Couldn’t refresh models')
  expect(radio('new-id')?.getAttribute('aria-checked')).toBe('true')
  expect(radio('GPT-5.6 Terra')).toBeDefined()
  await menuAction('Try again')
  expect(radio('New model')?.getAttribute('aria-checked')).toBe('true')
  expect(document.body.textContent).not.toContain('Not in the current list')
  expect(currentRunnerPick()?.model).toBe('new-id')
})

it('keeps setup and models unavailable while the composer is busy', async () => {
  await act(async () => root.render(<ModelPicker disabled />))
  expect(trigger().disabled).toBe(true)
  expect(mocks.models).not.toHaveBeenCalled()
  expect(mocks.accounts).not.toHaveBeenCalled()
})
