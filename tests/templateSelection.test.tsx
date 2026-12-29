// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TemplatePublish } from '../shared/tondoTemplates'
import { resourceChoices } from '../shared/tondoResources'
import * as upload from '../src/components/templates/CoverUpload'
import { TemplatePublisher } from '../src/components/templates/TemplatePublisher'
import { TemplateSelection } from '../src/components/templates/TemplateSelection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = {
  pages: [
    { id: 'a', name: 'Checkout' },
    { id: 'b', name: 'Support' },
    { id: 'c', name: 'Empty' },
  ],
  frames: [
    { id: 'x', pageId: 'a', name: 'Card', width: 390, height: 844, hidden: true, locked: true },
    { id: 'y', pageId: 'a', name: 'Receipt', width: 390, height: 844 },
    { id: 'z', pageId: 'b', name: 'Card help', width: 390, height: 844 },
  ],
}
const all = { pageIds: ['a', 'b', 'c'], frameIds: ['x', 'y', 'z'] }
const changed = vi.fn()

function Chooser() {
  const [selection, setSelection] = useState(all)
  return (
    <TemplateSelection
      source={source}
      selection={selection}
      busy={false}
      onChange={(next) => {
        changed(next)
        setSelection(next)
      }}
    />
  )
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  changed.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function box(name: string) {
  return document.querySelector<HTMLSpanElement>(`[title="${name}"]`)!.closest('label')!.querySelector('input')!
}

function button(name: string) {
  return Array.from(document.querySelectorAll('button')).find((el) => el.textContent === name)!
}

async function search(value: string) {
  const field = document.querySelector<HTMLInputElement>('input[type=search]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('keeps pages in sync with individual frames, including a partial page and an empty page', async () => {
  await act(async () => root.render(<Chooser />))
  expect(document.body.textContent).toContain('390 × 844')
  expect(document.body.textContent).toContain('Hidden')
  expect(document.body.textContent).toContain('Locked')
  expect(document.querySelector('[aria-label="Use Card as cover"]')).toBeNull()

  await act(async () => box('Card').click())
  expect(box('Checkout').indeterminate).toBe(true)
  expect(document.body.textContent).toContain('Pages 3/3 · Frames 2/3')
  await act(async () => box('Checkout').click())
  expect(box('Checkout').indeterminate).toBe(false)
  expect(box('Card').checked).toBe(true)
  await act(async () => box('Card help').click())
  expect(box('Support').checked).toBe(false)
  expect(box('Empty').checked).toBe(true)
  await act(async () => button('Clear').click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: [], frameIds: [] })
  await act(async () => button('Select all').click())
  expect(changed).toHaveBeenLastCalledWith(all)
})

it('limits page and bulk changes to matches while retaining global totals and other selections', async () => {
  await act(async () => root.render(<Chooser />))
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  document.querySelector('input[type=search]')!.dispatchEvent(enter)
  expect(enter.defaultPrevented).toBe(true)
  await search('  CARD ')
  expect(document.querySelectorAll('[type=checkbox]')).toHaveLength(4)
  await act(async () => button('Clear shown').click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['a', 'c'], frameIds: ['y'] })
  expect(document.body.textContent).toContain('Pages 2/3 · Frames 1/3')
  await act(async () => button('Select shown').click())
  await act(async () => box('Checkout').click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['a', 'c', 'b'], frameIds: ['y', 'z'] })
  await search('missing')
  expect(document.body.textContent).toContain('No matching pages or frames')
  expect(button('Select shown').disabled).toBe(true)
  await search('checkout')
  expect(box('Checkout').indeterminate).toBe(true)
  expect(box('Receipt').checked).toBe(true)
  expect(box('Card').checked).toBe(false)
})

it('drops a generated cover when its frame is excluded, even if later reselected', async () => {
  const submitted = vi.fn()
  const render = vi.spyOn(upload, 'readCover').mockResolvedValue('data:image/jpeg;base64,AAAA')
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === resourceChoices.brands) return new Response(null, { status: 404 })
    if (url.endsWith('source/project')) return Response.json(source)
    if (url === '/i/x.jpg?preview&download') return new Response(new Blob())
    if (init.method === 'POST') {
      const input = JSON.parse(String(init.body)) as TemplatePublish
      submitted(input)
      return Response.json({ ...input, id: 'template', version: 1 })
    }
    return Response.json({ items: [], scopes: ['personal'] })
  })
  vi.stubGlobal('fetch', fetch)
  await act(async () =>
    root.render(<TemplatePublisher workspaceId={null} canvas={{ id: 'project', name: 'Site' }} onClose={vi.fn()} />),
  )
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Use Card as cover"]')!.click())
  expect(render).toHaveBeenCalledOnce()
  await act(async () => box('Receipt').click())
  expect(button('Remove cover')).toBeDefined()
  await act(async () => box('Card').click())
  expect(button('Remove cover')).toBeUndefined()
  await act(async () => box('Checkout').click())
  await act(async () => document.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
  expect(submitted).toHaveBeenCalledWith(
    expect.objectContaining({
      cover: null,
      selection: { pageIds: ['b', 'c', 'a'], frameIds: ['z', 'x', 'y'], wholeCanvas: true },
    }),
  )
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('source/project'))).toHaveLength(1)
})

it('starts with only the matching frames and their pages, then can add more', async () => {
  await act(async () => root.render(<Chooser />))
  await search('Receipt')
  await act(async () => button('Only matches').click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['a'], frameIds: ['y'] })
  await search('Card')
  await act(async () => button('Select shown').click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['a', 'b'], frameIds: ['y', 'x', 'z'] })
})
