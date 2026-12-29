// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  navigate: vi.fn(),
  update: vi.fn(),
  preview: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({
  api: { workspaceLibraries: mocks.list, previewLibraryUpdate: mocks.preview, updateLibraryEverywhere: mocks.update },
  ApiError: Error,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/desktop', () => ({ openCanvasTab: () => false }))
vi.mock('../src/lib/navigate', () => ({ navigate: mocks.navigate }))
import { WorkspaceLibraries } from '../src/components/WorkspaceLibraries'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The Workspace page's Libraries pane. */

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  mocks.list.mockReset()
  mocks.navigate.mockReset()
  mocks.update.mockReset()
  mocks.preview.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('lists each library with what it offers, and opens its canvas', async () => {
  mocks.list.mockResolvedValue([
    { id: 'lib1', name: 'Design system', components: 12, publishedAt: Date.now() - 60_000, usedBy: 1 },
  ])
  await act(async () => root.render(<WorkspaceLibraries workspaceId="ws1" />))
  expect(mocks.list).toHaveBeenCalledWith('ws1')
  expect(container.textContent).toContain('Design system')
  expect(container.textContent).toContain('12 components · used on 1 canvas · published')
  /* nobody is behind, so there is nothing to update everywhere */
  expect(container.querySelector('[data-library-update-everywhere]')).toBeNull()
  await act(async () => container.querySelector('button')!.click())
  expect(mocks.navigate).toHaveBeenCalledWith('/c/lib1')
})

const library = { id: 'lib1', name: 'Design system', components: 12, publishedAt: Date.now() - 60_000, usedBy: 3 }
const component = (name: string, to = 2) => ({ name, from: 1, to })
const landing = {
  canvas_id: 'k1',
  canvas_name: 'Landing',
  components: [component('Button')],
  revision: 'v1',
  editable: true,
}
const pricing = {
  ...landing,
  canvas_id: 'k2',
  canvas_name: 'Pricing',
  components: [component('Button'), component('Card')],
}
const preview = (...consumers: (typeof landing)[]) => ({
  library: { canvas_id: 'lib1', canvas_name: library.name },
  consumers,
})
const dialog = () => document.querySelector('[data-library-review]')!
const button = (label: string) => Array.from(dialog().querySelectorAll('button')).find((b) => b.textContent === label)!
const click = (label: string) => act(async () => button(label).click())
async function open() {
  mocks.list.mockResolvedValueOnce([{ ...library, behind: 2 }]).mockResolvedValue([{ ...library, behind: 0 }])
  await act(async () => root.render(<WorkspaceLibraries workspaceId="ws1" />))
  expect(container.textContent).toContain('used on 3 canvases · 2 on an older version · published')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-library-update-everywhere]')!.click())
  expect(mocks.preview).toHaveBeenCalledWith('lib1')
  expect(mocks.update).not.toHaveBeenCalled()
}

it('reviews the fresh list and keeps exclusions on retry after partial success', async () => {
  const docs = { ...landing, canvas_id: 'k3', canvas_name: 'Docs' }
  mocks.preview.mockResolvedValueOnce(preview(landing, pricing, docs)).mockResolvedValue(
    preview({ ...pricing, revision: 'v2', components: [component('Card', 3)] }, docs, {
      ...landing,
      canvas_id: 'k4',
    }),
  )
  mocks.update
    .mockResolvedValueOnce({
      canvases: [landing, pricing].map(({ canvas_id, canvas_name }) => ({
        canvas_id,
        canvas_name,
        updated: ['Button'],
        frames_changed: 1,
        approvals_withdrawn: 0,
      })),
      skipped: [{ canvas_id: 'k2', canvas_name: 'Pricing', reason: 'failed', message: 'refused' }],
    })
    .mockResolvedValueOnce({
      canvases: [
        { canvas_id: 'k2', canvas_name: 'Pricing', updated: ['Card'], frames_changed: 1, approvals_withdrawn: 0 },
      ],
      skipped: [],
    })
  await open()
  expect(dialog().textContent).toContain('3 of 3 selected')
  await click('Clear')
  expect(button('Update 0 canvases').disabled).toBe(true)
  await click('Select all')
  await act(async () => dialog().querySelectorAll('input')[2]!.click())
  await click('Update 2 canvases')
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('lib1', [
    { canvas_id: 'k1', revision: 'v1' },
    { canvas_id: 'k2', revision: 'v1' },
  ])
  expect(dialog().querySelectorAll('li')).toHaveLength(2)
  expect(dialog().textContent).toContain('Couldn’t finish')
  expect(dialog().textContent).toContain('Button · 1 frame changed')
  await click('Review remaining')
  expect(mocks.update).toHaveBeenCalledTimes(1)
  expect(dialog().textContent).toContain('1 of 3 selected')
  expect(dialog().textContent).toContain('Card v1 → v3')
  await click('Update 1 canvas')
  expect(mocks.update).toHaveBeenLastCalledWith('lib1', [{ canvas_id: 'k2', revision: 'v2' }])
  expect(dialog().textContent).toContain('1 canvas updated')
  await click('Close')
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[data-library-update-everywhere]')).toBeNull()
})

it('re-reads after a failed preview or lost reply and never replays a write', async () => {
  mocks.preview
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(preview(landing))
    .mockResolvedValue(preview())
  mocks.update.mockRejectedValueOnce(new Error('lost'))
  await open()
  await click('Try again')
  await click('Update 1 canvas')
  expect(dialog().textContent).toContain('Some canvases may have updated')
  await click('Review remaining')
  expect(dialog().textContent).toContain('No updates are waiting')
  expect(mocks.update).toHaveBeenCalledTimes(1)
  expect(dialog().querySelector('input')).toBeNull()
})

it('offers no write when every canvas is read-only or the caller cannot publish', async () => {
  mocks.preview
    .mockResolvedValueOnce(preview({ ...landing, editable: false }))
    .mockRejectedValueOnce(Object.assign(new Error(), { status: 403 }))
  await open()
  expect(dialog().textContent).toContain('You need edit access')
  expect(dialog().querySelector('input')).toBeNull()
  mocks.list.mockResolvedValue([{ ...library, behind: 1 }])
  await click('Close')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-library-update-everywhere]')!.click())
  expect(dialog().textContent).toContain('permission to edit and publish')
  expect(dialog().textContent).not.toContain('Landing')
  expect(mocks.update).not.toHaveBeenCalled()
})

it('does not claim complete success when a result has been withheld', async () => {
  mocks.preview.mockResolvedValue(preview(landing, pricing))
  mocks.update.mockResolvedValue({
    canvases: [
      { canvas_id: 'k1', canvas_name: 'Landing', updated: ['Button'], frames_changed: 1, approvals_withdrawn: 0 },
    ],
    skipped: [],
  })
  await open()
  await click('Update 2 canvases')
  expect(dialog().textContent).toContain('Couldn’t confirm the result')
  expect(dialog().textContent).toContain('Landing')
  expect(dialog().textContent).not.toContain('Pricing')
})

it('explains changed and unreached uses without redisplaying a name after access was lost', async () => {
  mocks.preview.mockResolvedValue(preview(landing, pricing, { ...pricing, canvas_id: 'k3', canvas_name: 'Archive' }))
  mocks.update.mockResolvedValue({
    canvases: [],
    skipped: [
      { canvas_id: 'k1', canvas_name: 'Landing', reason: 'changed' },
      { canvas_id: 'k2', canvas_name: 'Pricing', reason: 'not_reached' },
      { reason: 'no_edit_access' },
    ],
  })
  await open()
  await click('Update 3 canvases')
  expect(dialog().textContent).toContain('Changed since review')
  expect(dialog().textContent).toContain('Not started')
  expect(dialog().textContent).toContain('You need edit access')
  expect(dialog().textContent).not.toContain('Archive')
})

it('says how to make the first library, and when the list could not be read', async () => {
  mocks.list.mockResolvedValue([])
  await act(async () => root.render(<WorkspaceLibraries workspaceId="ws1" />))
  expect(container.textContent).toContain('No libraries yet')

  mocks.list.mockRejectedValue(new Error('offline'))
  await act(async () => root.render(<WorkspaceLibraries workspaceId="ws2" />))
  expect(container.textContent).toContain('Couldn’t load the libraries')
})
