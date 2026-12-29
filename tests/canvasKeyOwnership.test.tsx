// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Stage } from '../src/components/Stage'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { useCanvasKeyboard } from '../src/hooks/use-canvas-keyboard'
import { setActionHost, type ActionHost } from '../src/lib/actions/registry'
import * as edits from '../src/lib/layerEdits'
import * as walk from '../src/lib/selectionKeys'
import { useStore } from '../src/lib/store'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Canvas() {
  useCanvasKeyboard(false)
  return (
    <TooltipProvider>
      <Stage onAddFrame={() => {}} hideTools />
    </TooltipProvider>
  )
}

const openPalette = vi.fn()
const openAgent = vi.fn()
const mod = { metaKey: true }
let root: Root

beforeEach(() => {
  useStore.getState().setCanvas({ id: 'c', name: 'Test', frames: [], createdAt: 1, updatedAt: 1 })
  useStore.getState().setTool('select')
  const host: Partial<ActionHost> = { openPalette, openAgent, guest: false, presenting: false }
  setActionHost(host as ActionHost)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<Canvas />))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  document.body.style.pointerEvents = ''
  setActionHost(null)
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event.defaultPrevented
}

it.each([{ isComposing: true }, { keyCode: 229 }])('leaves composition keys to the IME (%o)', (ime) => {
  const field = document.body.appendChild(document.createElement('input'))
  expect(press(field, 'k', { ...mod, ...ime })).toBe(false)
  expect(openPalette).not.toHaveBeenCalled()
  const enter = vi.spyOn(walk, 'enterSelection').mockReturnValue(true)
  const select = vi.spyOn(useStore.getState(), 'select')
  for (const key of ['Enter', 'Backspace', 'r', ' ', 'Escape']) expect(press(document.body, key, ime)).toBe(false)
  expect(enter).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  expect(useStore.getState()).toMatchObject({ tool: 'select', panMode: false })
})

it('leaves a cancelled key with the widget that handled it, even when it bubbles', () => {
  const widget = document.body.appendChild(document.createElement('div'))
  widget.addEventListener('keydown', (event) => event.preventDefault())
  const remove = vi.spyOn(edits, 'deleteSelection').mockReturnValue(true)
  const tab = vi.spyOn(walk, 'selectSibling').mockReturnValue(true)
  press(widget, 'k', mod)
  for (const key of ['Delete', 'Tab', 'r', ' ']) press(widget, key)
  expect(openPalette).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(tab).not.toHaveBeenCalled()
  expect(useStore.getState()).toMatchObject({ tool: 'select', panMode: false })
  expect(press(document.body, 'r')).toBe(true)
  expect(useStore.getState().tool).toBe('rectangle')
})

it('respects native fields, rich text and select typeahead while keeping global shortcuts', () => {
  const editor = document.createElement('div')
  editor.contentEditable = 'true'
  const trigger = document.createElement('button')
  trigger.setAttribute('role', 'combobox')
  const fields = [
    document.createElement('input'),
    document.createElement('textarea'),
    document.createElement('select'),
    editor,
    trigger,
  ]
  document.body.append(...fields)
  for (const field of fields) {
    for (const key of ['/', 'r', ' ', 'Backspace']) expect(press(field, key)).toBe(false)
    expect(useStore.getState()).toMatchObject({ tool: 'select', panMode: false })
    expect(press(field, 'k', mod)).toBe(true)
    expect(press(field, '/', mod)).toBe(true)
  }
  expect(openPalette).toHaveBeenCalledTimes(fields.length)
  expect(openAgent).toHaveBeenCalledTimes(fields.length)
})

it('leaves Space and typeahead to an open menu and reserves canvas chords', () => {
  const menu = document.body.appendChild(document.createElement('div'))
  menu.setAttribute('role', 'menu')
  const item = menu.appendChild(document.createElement('div'))
  expect(press(item, ' ')).toBe(false)
  expect(press(item, 'r')).toBe(false)
  expect(useStore.getState()).toMatchObject({ tool: 'select', panMode: false })
  expect(press(item, 'k', mod)).toBe(true)
  expect(openPalette).not.toHaveBeenCalled()
})

it('keeps global commands out of a modal, including fields portalled outside its card', () => {
  const modal = document.body.appendChild(document.createElement('div'))
  modal.dataset.slot = 'modal'
  modal.dataset.state = 'open'
  document.body.style.pointerEvents = 'none'
  const field = document.createElement('input')
  modal.append(field)
  expect(press(field, 'k', mod)).toBe(false)
  document.body.append(field)
  expect(press(field, 'k', mod)).toBe(false)
  expect(press(document.body, 'Backspace')).toBe(true)
  expect(openPalette).not.toHaveBeenCalled()
  modal.dataset.state = 'closed'
  expect(press(field, 'k', mod)).toBe(true)
  expect(openPalette).toHaveBeenCalledOnce()
})

it('never falls through from an unavailable Ungroup chord to deleting the selection', () => {
  const remove = vi.spyOn(edits, 'deleteSelection').mockReturnValue(true)
  expect(press(document.body, 'Backspace', mod)).toBe(true)
  expect(remove).not.toHaveBeenCalled()
  expect(press(document.body, 'Backspace')).toBe(true)
  expect(remove).toHaveBeenCalledOnce()
})
