// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileTypeControls } from '../src/components/MobileTypeControls'
import type { ElementInfo, StylePatch } from '../src/lib/frameBridge'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const apply = vi.fn<(patch: StylePatch) => void>()

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  apply.mockReset()
})

function show(overrides: Partial<ElementInfo> = {}, selection = 'first') {
  const info = {
    hasText: true,
    fontFamily: 'serif',
    fontFamilies: [],
    fontStyle: 'normal',
    fontFaces: [],
    fontSize: 16,
    fontWeight: '400',
    direction: 'ltr',
    textAlign: 'start',
    ...overrides,
  } as ElementInfo
  act(() => root.render(<MobileTypeControls key={selection} info={info} apply={apply} />))
}

const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Font size"]')!
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

function type(value: string) {
  act(() => {
    const input = field()
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function key(el: Element, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

it('keeps decimal input across a refresh and commits just once on Enter or blur', () => {
  show()
  type('18,25')
  show({ fontSize: 17 })
  expect(field().value).toBe('18,25')
  expect(apply).not.toHaveBeenCalled()
  key(field(), 'Enter')
  expect(document.activeElement).not.toBe(field())
  expect(field().value).toBe('18.25')
  type('23.5')
  act(() => field().blur())
  expect(apply.mock.calls).toEqual([[{ 'font-size': '18.25px' }], [{ 'font-size': '23.5px' }]])
})

it('discards invalid and cancelled edits and drops the draft on a keyed selection change', () => {
  show()
  for (const value of ['', '0', '-1', '12px junk', '16']) {
    type(value)
    act(() => field().blur())
    expect(field().value).toBe('16')
  }
  type('32')
  key(field(), 'Escape')
  expect(field().value).toBe('16')
  act(() => field().blur())
  type('28')
  show({ fontSize: 14 }, 'second')
  expect(field().value).toBe('14')
  expect(apply).not.toHaveBeenCalled()
})

it('steps from the latest tap through delayed replies and respects a subsequent external size', () => {
  show({ fontSize: 12.5 })
  const plus = button('Increase font size')
  act(() => plus.click())
  act(() => plus.click())
  show({ fontSize: 13.5 })
  expect(field().value).toBe('14.5')
  act(() => plus.click())
  expect(apply.mock.calls.map(([patch]) => patch['font-size'])).toEqual(['13.5px', '14.5px', '15.5px'])
  show({ fontSize: 15.5 })
  show({ fontSize: 2 })
  act(() => button('Decrease font size').click())
  expect(button('Decrease font size').disabled).toBe(true)
  expect(apply).toHaveBeenLastCalledWith({ 'font-size': '1px' })
})

it('requires an explicit size for mixed runs and steps the typed value without a second blur write', () => {
  show({ textMixed: { fontSize: true, fontWeight: true } })
  expect(field().value).toBe('')
  expect(field().placeholder).toBe('Mixed')
  expect(button('Font weight').textContent).toBe('Mixed')
  expect(button('Increase font size').disabled).toBe(true)
  type('21')
  key(field(), 'ArrowUp')
  act(() => field().blur())
  expect(apply.mock.calls).toEqual([[{ 'font-size': '22px' }]])
})

it('steps directly from a decimal draft and never increases a subpixel size on ArrowDown', () => {
  show()
  type(',5')
  key(field(), 'ArrowDown')
  expect(apply).not.toHaveBeenCalled()
  act(() => button('Increase font size').click())
  act(() => field().blur())
  expect(apply.mock.calls).toEqual([[{ 'font-size': '1.5px' }]])
})

it('keeps a variable weight available and sends the chosen numeric weight', () => {
  show({ fontWeight: '475' })
  const trigger = button('Font weight')
  expect(trigger.textContent).toBe('475')
  act(() => trigger.focus())
  key(trigger, 'ArrowDown')
  const bold = [...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === '700')!
  key(bold, 'Enter')
  expect(apply.mock.calls).toEqual([[{ 'font-weight': '700' }]])
})

it('resolves logical alignment in both directions and writes physical alignment', () => {
  show()
  expect(button('Align left').dataset.state).toBe('on')
  show({ direction: 'rtl' })
  expect(button('Align right').dataset.state).toBe('on')
  show({ direction: 'rtl', textAlign: 'end' })
  expect(button('Align left').dataset.state).toBe('on')
  act(() => button('Align center').click())
  expect(apply.mock.calls).toEqual([[{ 'text-align': 'center' }]])
})

it('keeps script fallbacks and does not offer a repair that would detach a weight token', () => {
  show({
    fontFamily: '"Studio", "Arabic, Display", serif',
    inline: { 'font-weight': 'var(--display)' },
    fontWeight: '900',
    fontFaces: [{ style: 'normal', weight: '400 700' }],
  })
  expect(host.querySelector('[role="status"]')?.textContent).toContain('900 Normal isn’t available')
  expect(host.querySelector('[role="status"] button')).toBeNull()
  act(() => {
    const family = host.querySelector<HTMLSelectElement>('select[aria-label="Font family"]')!
    family.value = '"Lora", serif'
    family.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(apply.mock.calls).toEqual([[{ 'font-family': '"Lora", "Arabic, Display", serif' }]])
})

it('does not propose a single correction for mixed styles', () => {
  show({
    fontFamily: 'Studio',
    textMixed: { fontStyle: true },
    fontFaces: [{ style: 'italic', weight: '700' }],
  })
  expect(button('Italic').getAttribute('aria-pressed')).toBe('mixed')
  expect(host.querySelector('[role="status"]')).toBeNull()
  act(() => button('Italic').click())
  expect(apply).toHaveBeenCalledWith({ 'font-style': 'italic' })
})

it('leaves different fallback stacks for the runtime to resolve, even with one primary family', () => {
  show({ fontFamily: 'Studio, Georgia, serif', mixedFontStacks: true })
  act(() => {
    const family = host.querySelector<HTMLSelectElement>('select[aria-label="Font family"]')!
    family.value = 'system-ui, sans-serif'
    family.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(apply.mock.calls).toEqual([[{ 'font-family': 'system-ui, sans-serif' }]])
})

it.each(['font-weight', 'font-style'] as const)('protects a nested %s binding in a suggested correction', (key) => {
  show({
    inline: {},
    fontBindings: [key],
    fontFamily: 'Studio',
    fontWeight: '900',
    fontStyle: 'italic',
    fontFaces: [{ style: 'normal', weight: '700' }],
  })
  expect(host.querySelector('[role="status"]')?.textContent).toContain('900 Italic')
  expect(host.querySelector('[role="status"] button')).toBeNull()
})

it('allows a style-only correction beside a nested weight binding', () => {
  show({
    inline: {},
    fontBindings: ['font-weight'],
    fontFamily: 'Studio',
    fontStyle: 'italic',
    fontFaces: [{ style: 'normal', weight: '400' }],
  })
  act(() => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click())
  expect(apply.mock.calls).toEqual([[{ 'font-style': 'normal' }]])
})
