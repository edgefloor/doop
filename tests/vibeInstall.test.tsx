// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), capture: vi.fn(), invoke: vi.fn() }))
vi.mock('../src/lib/navigate', () => ({ navigate: mocks.navigate }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: mocks.capture } }))
vi.mock('../src/lib/store', () => ({
  useStore: (select: (s: { presences: Record<string, never> }) => unknown) => select({ presences: {} }),
}))
import { ConnectModal } from '../src/components/ConnectModal'
import { DesktopVibeSetup } from '../src/pages/DesktopVibeSetup'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
const button = (label: string) =>
  Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
const text = () => document.body.textContent ?? ''

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('location', new URL('https://tondo.example.org'))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount() {
  await act(async () => root.render(<ConnectModal initialAgent="vibe" canvasId="canvas-1" onClose={vi.fn()} />))
}

function native() {
  vi.stubGlobal('__TONDO_DESKTOP__', '0.4.0')
  vi.stubGlobal('__TONDO_VIBE_SETUP__', true)
  vi.stubGlobal('__TAURI__', { core: { invoke: mocks.invoke } })
}

it('shows the setup command directly on the web without a desktop distribution', async () => {
  await mount()
  expect(document.querySelector('a[href^="tondo:"]')).toBeNull()
  expect(text()).not.toContain('Open Tondo Desktop')
  expect(text()).toContain('vibe mcp add tondo --url https://tondo.example.org/mcp')
  expect(text()).toContain('/mcp login tondo')
  expect(mocks.invoke).not.toHaveBeenCalled()
})

it('waits for successful native setup before displaying configured, without claiming agent presence', async () => {
  native()
  let finish!: () => void
  mocks.invoke.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  await mount()
  await act(async () => button('Add to Vibe')!.click())
  expect(button('Adding Tondo…')?.disabled).toBe(true)
  expect(text()).not.toContain('Tondo is configured')
  await act(async () => finish())
  expect(button('Added to Vibe')?.disabled).toBe(true)
  expect(text()).toContain('Tondo is configured')
  expect(text()).toContain('listening for Mistral Vibe')
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('vibe_add_mcp')
})

it('shows a native config conflict and permits retry', async () => {
  native()
  mocks.invoke.mockRejectedValueOnce('Vibe already has a different tondo connection.')
  await mount()
  await act(async () => button('Add to Vibe')!.click())
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('different tondo connection')
  expect(text()).not.toContain('Tondo is configured')
  mocks.invoke.mockResolvedValueOnce(undefined)
  await act(async () => button('Add to Vibe')!.click())
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(text()).toContain('Tondo is configured')
})

it('offers an update hint in older desktop shells instead of a broken command', async () => {
  vi.stubGlobal('__TONDO_DESKTOP__', '0.3.0')
  await mount()
  expect(text()).toContain('Update Tondo Desktop')
  expect(button('Add to Vibe')).toBeUndefined()
  expect(document.querySelector('a[href^="tondo:"]')).toBeNull()
  expect(mocks.invoke).not.toHaveBeenCalled()
})

it('opens a matching handoff as a review screen and requires a click to write config', async () => {
  native()
  vi.stubGlobal(
    'location',
    new URL(
      'https://tondo.example.org/desktop/connect/vibe?origin=https%3A%2F%2Ftondo.example.org&canvas=from-browser',
    ),
  )
  await act(async () => root.render(<DesktopVibeSetup />))
  expect(button('Add to Vibe')).toBeDefined()
  expect(text()).toContain('Work on Tondo canvas from-browser.')
  expect(text()).not.toContain('listening for')
  expect(mocks.invoke).not.toHaveBeenCalled()
  await act(async () => button('Done')!.click())
  expect(mocks.navigate).toHaveBeenCalledWith('/c/from-browser')
})

it('rejects a different server handoff without offering an installation button', async () => {
  native()
  vi.stubGlobal(
    'location',
    new URL('https://tondo.example.org/desktop/connect/vibe?origin=http%3A%2F%2Flocalhost%3A4301'),
  )
  await act(async () => root.render(<DesktopVibeSetup />))
  expect(text()).toContain('Open the matching Tondo server')
  expect(button('Add to Vibe')).toBeUndefined()
  expect(mocks.invoke).not.toHaveBeenCalled()
})
