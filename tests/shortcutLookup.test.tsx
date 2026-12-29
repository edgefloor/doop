// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ShortcutsSheet } from '../src/components/ShortcutsSheet'
import { IS_MAC } from '../src/lib/actions/chords'
import { claimNewCanvas, initDesktopShell, useTabs } from '../src/lib/desktop'
import { setLocale } from '../src/lib/i18n'
import { navigate } from '../src/lib/navigate'
import { useStore } from '../src/lib/store'
import { onViewCommand } from '../src/lib/viewMenu'

vi.mock('../src/lib/navigate', () => ({ navigate: vi.fn() }))
vi.mock('../src/lib/auth', () => ({ authClient: {} }))
vi.mock('../src/lib/shell', async (load) => ({ ...(await load<object>()), isDesktopShell: () => true }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const create = vi.fn()
const close = vi.fn(async () => {})
const view = vi.fn()
const menu = new Map<string, (event: { payload: string }) => void>()
const mod = { ctrlKey: !IS_MAC, metaKey: IS_MAC }
const shell = window as Window & { __TAURI__?: unknown }
let root: Root
let field: HTMLInputElement

beforeAll(() => {
  shell.__TAURI__ = {
    window: { getCurrentWindow: () => ({ close }) },
    event: {
      listen: async (name: string, handler: (event: { payload: string }) => void) => {
        menu.set(name, handler)
      },
    },
  }
  const listeners = vi.spyOn(document, 'addEventListener')
  initDesktopShell()
  const registered = listeners.mock.calls.slice()
  listeners.mockRestore()
  const release = claimNewCanvas(create)
  const unsubscribe = onViewCommand(view)
  return () => {
    for (const [name, handler, options] of registered) document.removeEventListener(name, handler, options)
    release()
    unsubscribe()
    delete shell.__TAURI__
  }
})

beforeEach(() => {
  useStore.getState().setCanvas({ id: 'test', name: 'Test', frames: [], createdAt: 1, updatedAt: 1, role: 'view' })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<ShortcutsSheet onClose={vi.fn()} />))
  field = document.querySelector('input')!
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
  useTabs.setState({ tabs: [] })
  setLocale('en')
  vi.clearAllMocks()
})

function listen() {
  act(() => document.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!.click())
  expect(document.activeElement).toBe(field)
  expect(field.readOnly).toBe(true)
}

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  act(() => {
    field.dispatchEvent(event)
  })
  return event.defaultPrevented
}

it.each([
  ['n', 'KeyN'],
  ['w', 'KeyW'],
  ['1', 'Digit1'],
  ['3', 'Digit3'],
  [',', 'Comma'],
])('looks up the desktop chord %s without running it, including auto-repeat', (key, code) => {
  history.replaceState(null, '', '/c/test')
  const tabs = [
    { id: 'test', name: 'Test' },
    { id: 'other', name: 'Other' },
  ]
  useTabs.setState({ tabs })
  listen()
  expect(press(key, { ...mod, code })).toBe(true)
  const repeated = press(key, { ...mod, code, repeat: true })
  expect(create).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  expect(useTabs.getState().tabs).toEqual(tabs)
  expect(repeated).toBe(true)
  expect(field.value).toBe((IS_MAC ? '⌘' : 'Ctrl+') + key.toUpperCase())
  if (key === 'n') expect(document.querySelector('li')?.textContent).toContain('New canvas')
})

it('reserves native menu shortcuts only during lookup and leaves ordinary editing alone', () => {
  listen()
  menu.get('close-tab')!({ payload: '' })
  menu.get('view-command')!({ payload: 'rulers' })
  expect(close).not.toHaveBeenCalled()
  expect(view).not.toHaveBeenCalled()
  expect(press('Tab')).toBe(false)
  expect(press('a', mod)).toBe(false)
  expect(press('Backspace')).toBe(false)
  menu.get('close-tab')!({ payload: '' })
  menu.get('view-command')!({ payload: 'rulers' })
  expect(close).toHaveBeenCalledOnce()
  expect(view).toHaveBeenCalledWith('rulers')
  press('n', mod)
  expect(create).toHaveBeenCalledOnce()
})

it('leaves composition keys to the input without firing shell commands or ending lookup', () => {
  listen()
  for (const key of ['n', 'w']) expect(press(key, { ...mod, isComposing: true })).toBe(false)
  expect(field.readOnly).toBe(true)
  expect(create).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

it('respects a field that consumed Close Tab', () => {
  field.addEventListener('keydown', (event) => event.preventDefault(), { once: true })
  press('w', mod)
  expect(close).not.toHaveBeenCalled()
  press('w', mod)
  expect(close).toHaveBeenCalledOnce()
})

it.each([
  ['p', 'Контур'],
  ['r', 'Прямоугольник'],
])('explains unavailable %s in the current locale and follows live role changes', (key, label) => {
  act(() => setLocale('ru'))
  listen()
  press(key)
  const result = () => document.querySelector('li')?.textContent
  expect(result()).toContain(label)
  expect(result()).toContain('Нужны права на редактирование')
  act(() => useStore.getState().setRole('edit', false))
  expect(result()).toContain(label)
  expect(result()).not.toContain('Нужны права')
  act(() => useStore.getState().setRole('comment', false))
  expect(result()).toContain('Нужны права на редактирование')
})

it('distinguishes comment access from edit access and leaves Hand available to viewers', () => {
  listen()
  press('h')
  expect(document.querySelector('li')?.textContent).toBe('HandH')
  listen()
  press('c')
  expect(document.querySelector('li')?.textContent).toContain('Requires comment access')
  act(() => useStore.getState().setRole('comment', false))
  expect(document.querySelector('li')?.textContent).toBe('CommentC')
})
