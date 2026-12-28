// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountSettings } from '../src/components/AccountSettings'
import { useOnboardingAsk } from '../src/hooks/use-onboarding'
import type { OnboardingProfile } from '../shared/onboarding'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  onboarding: vi.fn<() => Promise<{ profile: OnboardingProfile | null }>>(),
  saveOnboarding: vi.fn<() => Promise<{ profile: OnboardingProfile }>>(),
  useMe: vi.fn(),
  useTondo: vi.fn(),
}))
vi.mock('../src/lib/auth', () => ({
  authClient: {
    listAccounts: async () => ({ data: [], error: null }),
    useSession: () => ({ data: { user: { id: 'alice', name: 'Alice', email: 'alice@example.test' } } }),
  },
}))
vi.mock('../src/lib/tondo', () => ({ useTondo: mocks.useTondo }))
vi.mock('../src/lib/me', () => ({ useMe: mocks.useMe }))
vi.mock('../src/lib/loginMethods', () => ({ useOidcConfig: () => ({ emailPassword: true }) }))
vi.mock('../src/lib/api', () => ({
  api: { onboarding: mocks.onboarding, saveOnboarding: mocks.saveOnboarding, notificationSettings: async () => null },
}))
vi.mock('../src/components/DeleteAccount', () => ({ DeleteAccountCard: () => null }))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  mocks.onboarding.mockReset()
  mocks.saveOnboarding.mockReset()
  mocks.useTondo.mockReturnValue(null)
  mocks.useMe.mockImplementation((id) => (id ? { id } : null))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const render = () => act(async () => root.render(<AccountSettings />))
const update = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Edit answers')

function Arrival() {
  const { survey, pending } = useOnboardingAsk('alice')
  return pending ? 'Loading' : survey
}

it('leaves a self-hosted arrival clear without loading or submitting a profile', async () => {
  await act(async () => root.render(<Arrival />))
  expect(container.textContent).toBe('')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(mocks.onboarding).not.toHaveBeenCalled()
  expect(mocks.saveOnboarding).not.toHaveBeenCalled()
})

it('still records partial answers when closing the hosted first-run prompt', async () => {
  mocks.useTondo.mockReturnValue({ config: { hosted: true } })
  mocks.onboarding.mockResolvedValue({ profile: null })
  await act(async () => root.render(<Arrival />))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-option=designer]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label=Close]')!.click())
  expect(mocks.saveOnboarding).toHaveBeenCalledExactlyOnceWith({ role: 'designer', intent: null })
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

it('can leave an unanswered profile in Settings and reopen it without saving', async () => {
  mocks.onboarding.mockResolvedValue({ profile: null })
  await render()
  await act(async () => update()!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-option=designer]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label=Close]')!.click())
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(mocks.saveOnboarding).not.toHaveBeenCalled()
  await act(async () => update()!.click())
  expect(document.querySelector('[data-option=designer]')?.getAttribute('aria-checked')).toBe('false')
})

it('waits for the saved answers before opening the survey', async () => {
  let resolve!: (value: { profile: OnboardingProfile }) => void
  mocks.onboarding.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await render()
  expect(update()).toBeUndefined()
  await act(async () => resolve({ profile: { role: 'designer', intent: 'email', completedAt: 1 } }))
  await act(async () => update()!.click())
  expect(document.querySelector('[data-option="designer"]')?.getAttribute('aria-checked')).toBe('true')
})

it('keeps new edits open when an earlier dismissed save completes', async () => {
  const profile = { role: 'designer', intent: 'email', completedAt: 1 } as const
  mocks.onboarding.mockResolvedValue({ profile })
  let resolve!: (value: { profile: OnboardingProfile }) => void
  mocks.saveOnboarding.mockReturnValueOnce(
    new Promise((complete) => {
      resolve = complete
    }),
  )
  await render()
  await act(async () => update()!.click())
  const escape = () =>
    act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  for (const label of ['Continue', 'Save answers']) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
      (el) => el.textContent === label,
    )
    await act(async () => button!.click())
  }
  expect(mocks.saveOnboarding).toHaveBeenCalledOnce()
  await escape()
  expect(document.querySelector('[data-testid="onboarding-survey"]')).toBeNull()
  await act(async () => update()!.click())
  const engineer = document.querySelector<HTMLButtonElement>('[data-option="engineer"]')!
  await act(async () => engineer.click())
  await act(async () => resolve({ profile }))
  expect(engineer.isConnected).toBe(true)
  expect(engineer.getAttribute('aria-checked')).toBe('true')
})

it('does not open a blank questionnaire when loading fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.onboarding.mockRejectedValueOnce(new Error('offline'))
  await render()
  expect(update()).toBeUndefined()
})

it('keeps the survey out of read-only impersonation sessions', async () => {
  mocks.useMe.mockReturnValue({ id: 'alice', impersonating: { byName: 'Admin' } })
  await render()
  expect(mocks.onboarding).not.toHaveBeenCalled()
  expect(update()).toBeUndefined()
})
