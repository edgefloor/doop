// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCanvasDrawing } from '../src/components/CanvasDrawing'
import { actionById } from '../src/lib/actions/registry'
import * as drawing from '../src/lib/drawing'
import { useStore } from '../src/lib/store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Pen() {
  const ref = useRef<HTMLDivElement>(null)
  const pen = useCanvasDrawing(ref)
  return (
    <div
      ref={ref}
      data-cursor={pen.penCursor}
      onPointerDownCapture={pen.onPointerDown}
      onPointerMove={pen.onPointerMove}
    >
      {pen.preview}
    </div>
  )
}

let host: HTMLDivElement
let stage: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.spyOn(drawing, 'saveDrawing').mockResolvedValue()
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [], createdAt: 1, updatedAt: 1 })
  useStore.setState({ tool: 'path', rulers: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<Pen />))
  stage = host.querySelector('div')!
  Object.assign(stage, { setPointerCapture: () => {}, hasPointerCapture: () => false })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

function pointer(type: string, clientX: number, clientY: number, init: PointerEventInit = {}) {
  const event = new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, clientX, clientY, ...init })
  act(() => {
    stage.dispatchEvent(event)
  })
}

function place(x: number, y: number, init?: PointerEventInit) {
  pointer('pointerdown', x, y, init)
  pointer('pointerup', x, y, init)
}

function key(key: string, init: KeyboardEventInit = {}, target: HTMLElement = stage, type = 'keydown') {
  const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event.defaultPrevented
}

const path = () => stage.querySelector('path')?.getAttribute('d')
const count = () => stage.querySelectorAll('[data-path-anchor]').length

it('updates a still preview with Shift and places the same 45° segment from the last point', () => {
  place(10, 10)
  place(100, 50)
  pointer('pointermove', 140, 80)
  const free = path()
  key('Shift', { shiftKey: true })
  const constrained = path()
  expect(constrained).toBe('M 2 2 L 92 42 L 127.36 77.36')
  key('Shift', {}, stage, 'keyup')
  expect(path()).toBe(free)
  place(140, 80, { shiftKey: true })
  expect(path()).toBe(constrained)
  key('Enter')
  expect(drawing.saveDrawing).toHaveBeenCalledOnce()
  expect(drawing.pathData(vi.mocked(drawing.saveDrawing).mock.calls[0]![0])).toBe(constrained)
})

it('finishes a double tap at the pointer even if Shift moved the placed anchor away', () => {
  place(10, 10)
  place(110, 30, { shiftKey: true })
  place(110, 30, { shiftKey: true })
  const saved = vi.mocked(drawing.saveDrawing).mock.calls[0]![0]
  expect(saved.points).toHaveLength(2)
  expect(saved.points?.[1]?.y).toBe(10)
})

it('lets the first anchor win over Shift unless Alt bypasses snapping', () => {
  place(10, 10)
  place(100, 30)
  pointer('pointermove', 14, 10, { shiftKey: true })
  expect(stage.dataset.cursor).toBe('pen-close')
  expect(path()).toMatch(/ Z$/)
  key('Alt', { shiftKey: true, altKey: true })
  expect(stage.dataset.cursor).toBe('pen')
  const bypass = path()
  expect(bypass).toMatch(/ L [\d.]+ 22$/)
  place(14, 10, { shiftKey: true, altKey: true })
  expect(path()).toBe(bypass)
  place(14, 10, { shiftKey: true })
  expect(vi.mocked(drawing.saveDrawing).mock.calls[0]![0].closed).toBe(true)
})

it('previews ruler snaps, lets Alt bypass them, and measures a drag from the press', () => {
  const { activePageId, canvas } = useStore.getState()
  useStore.setState({
    rulers: true,
    canvas: { ...canvas!, guides: [{ id: 'guide', pageId: activePageId!, axis: 'v', at: 100 }] },
  })
  place(10, 10)
  pointer('pointermove', 94, 30)
  expect(path()).toBe('M 2 2 L 92 22')
  key('Alt', { altKey: true })
  expect(path()).toBe('M 2 2 L 86 22')
  key('Alt', {}, stage, 'keyup')
  pointer('pointerdown', 94, 30)
  pointer('pointermove', 95, 30)
  pointer('pointerup', 95, 30)
  expect(path()).toBe('M 2 2 L 92 22')
})

it('keeps handles through local undo and redo down to an empty draft, and discards redo on a new point', () => {
  place(10, 10)
  pointer('pointerdown', 80, 90)
  pointer('pointermove', 106, 93, { shiftKey: true })
  pointer('pointerup', 106, 93)
  const curved = path()
  expect(curved).toContain(' C ')
  expect(key('z', { metaKey: true })).toBe(true)
  expect(count()).toBe(1)
  expect(key('Backspace')).toBe(true)
  expect(path()).toBeUndefined()
  expect(key('z', { ctrlKey: true })).toBe(true)
  expect(key('Z', { metaKey: true, shiftKey: true })).toBe(true)
  expect(count()).toBe(1)
  key('Z', { ctrlKey: true, shiftKey: true })
  expect(path()).toBe(curved)
  key('Delete')
  place(100, 10)
  expect(key('Z', { metaKey: true, shiftKey: true })).toBe(true)
  expect(path()).toBe('M 2 2 L 92 2')
  expect(drawing.saveDrawing).not.toHaveBeenCalled()
  key('Escape')
  expect(key('z', { metaKey: true })).toBe(false)
})

it('leaves fields, menus, IME composition and unrelated shortcuts alone', () => {
  place(10, 10)
  place(100, 30)
  const input = document.createElement('input')
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  host.append(input, menu)
  expect(key('z', { metaKey: true }, input)).toBe(false)
  expect(key('z', { metaKey: true }, menu)).toBe(false)
  expect(key('z', { metaKey: true, isComposing: true })).toBe(false)
  expect(key('z', { ctrlKey: true, altKey: true })).toBe(false)
  expect(key('Enter', { metaKey: true, altKey: true })).toBe(false)
  expect(key('Backspace', { metaKey: true })).toBe(false)
  expect(count()).toBe(2)
})

it('keeps keys from racing a closing drag and drops its listeners on cancellation', () => {
  place(10, 10)
  place(100, 30)
  pointer('pointerdown', 10, 10)
  expect(key('z', { ctrlKey: true })).toBe(true)
  key('Delete')
  key('Enter')
  expect(count()).toBe(2)
  pointer('pointercancel', 10, 10)
  pointer('pointermove', 90, 90)
  pointer('pointerup', 90, 90)
  expect(path()).toBeUndefined()
  expect(key('Z', { metaKey: true, shiftKey: true })).toBe(false)
  expect(drawing.saveDrawing).not.toHaveBeenCalled()
})

it.each(['Delete', 'Backspace'])('owns Shift+%s after a constrained point and at the start of history', (remove) => {
  place(10, 10)
  place(100, 30, { shiftKey: true })
  expect(key(remove, { shiftKey: true })).toBe(true)
  expect(count()).toBe(1)
  expect(key(remove, { shiftKey: true, repeat: true })).toBe(true)
  expect(count()).toBe(1)
  expect(key(remove, { shiftKey: true })).toBe(true)
  expect(key(remove, { shiftKey: true })).toBe(true)
  expect(count()).toBe(0)
  expect(key('z', { ctrlKey: true, shiftKey: true })).toBe(true)
  expect(count()).toBe(1)
})

it('shares unfinished history with commands, including during drags and at either end', () => {
  const command = (id: string) =>
    act(() => {
      actionById(id).run()
    })
  place(10, 10)
  pointer('pointerdown', 80, 90)
  command('undo')
  expect(count()).toBe(2)
  pointer('pointermove', 106, 93)
  pointer('pointerup', 106, 93)
  const curve = path()
  command('undo')
  expect(count()).toBe(1)
  key('z', { ctrlKey: true })
  expect(count()).toBe(0)
  command('undo')
  expect(count()).toBe(0)
  command('redo')
  command('redo')
  expect(path()).toBe(curve)
  command('redo')
  expect(path()).toBe(curve)
  expect(drawing.saveDrawing).not.toHaveBeenCalled()
})

it('keeps the unfinished path while temporarily zooming, but releases it on a real tool change', () => {
  place(10, 10)
  place(100, 30)
  const original = path()
  act(() => useStore.getState().setTool('zoom'))
  act(() => useStore.getState().setTool('path'))
  expect(path()).toBe(original)
  act(() => useStore.getState().setTool('select'))
  expect(path()).toBeUndefined()
})

it('retains settled anchors on blur but releases history if edit access is lost while Z is held', () => {
  place(10, 10)
  place(100, 30)
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
  expect(count()).toBe(2)
  act(() => useStore.getState().setTool('zoom'))
  act(() => useStore.getState().setRole('view', false))
  expect(count()).toBe(0)
  expect(key('z', { ctrlKey: true })).toBe(false)
})
