// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'
import { api } from '../src/lib/api'
import { editorSession, openEditorSession } from '../src/lib/editorSession'
import { placePdfPages } from '../src/lib/frameClipboard'
import { undo } from '../src/lib/history'
import type { ImportedPdfPage } from '../src/lib/pdfImport'
import { useStore } from '../src/lib/store'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const picture = '<img src="data:image/png;base64,QQ==">'
const asset = { url: '/a/photo.png', mime: 'image/png', size: 1 }

function page(name: string, html = '<p>Editable</p>'): ImportedPdfPage {
  return { name, width: 100, height: 80, html, texts: 1, layers: 0, fonts: { embedded: [], fallback: [] } }
}

function frame(id: string, rest: Partial<Frame> = {}): Frame {
  return {
    id,
    canvasId: 'c',
    name: id,
    x: 450,
    y: 360,
    width: 100,
    height: 80,
    html: '',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Tester',
    ...rest,
  }
}

beforeEach(() => {
  openEditorSession('c')
  const state = useStore.getState()
  state.setCanvas({
    id: 'c',
    name: 'Canvas',
    frames: [],
    createdAt: 1,
    updatedAt: 1,
    pages: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ],
  })
  state.setActivePage('a')
  state.setViewport({ x: 0, y: 0, zoom: 1 })
  state.select(null)
  const stage = document.createElement('div')
  stage.className = 'stage'
  document.body.append(stage)
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 60, 1000, 800))
  vi.spyOn(api, 'uploadAsset').mockResolvedValue(asset)
  vi.spyOn(api, 'createFrame').mockImplementation(async (_, input) => frame(input.name, input))
  vi.spyOn(api, 'deleteFrame').mockResolvedValue({})
})

afterEach(() => {
  document.body.replaceChildren()
  editorSession().dispose()
  vi.restoreAllMocks()
})

it('centres the ordered row on the drop in stage coordinates without scaling or changing the preview', async () => {
  useStore.getState().setViewport({ x: 100, y: 20, zoom: 2 })
  const large = { ...page('7', picture), width: 1200, height: 1400 }
  const results = await placePdfPages('c', [large, page('9')], { x: 580, y: 280 })
  // Drop centre (200, 100) in world pixels. The two pages span 1340px.
  expect(results).toMatchObject([
    {
      status: 'fulfilled',
      value: { name: '7', pageId: 'a', x: -470, y: -600, width: 1200, height: 1400, html: '<img src="/a/photo.png">' },
    },
    { status: 'fulfilled', value: { name: '9', pageId: 'a', x: 770, y: 60, width: 100, height: 80 } },
  ])
  expect(large.html).toBe(picture)
  expect(api.uploadAsset).toHaveBeenCalledExactlyOnceWith('c', expect.objectContaining({ type: 'image/png', size: 1 }))
})

it('centres on the stage when only another page is occupied', async () => {
  useStore.getState().upsertFrame(frame('outside', { pageId: 'b' }))
  await placePdfPages('c', [page('1')])
  expect(api.createFrame).toHaveBeenCalledWith('c', expect.objectContaining({ x: 450, y: 360 }))
})

it('keeps the row clear of rotated work and a second obstacle added during upload', async () => {
  const state = useStore.getState()
  // Only the rotated box reaches the row. Its bottom edge is at y=410.
  state.upsertFrame(frame('turned', { x: 680, y: 300, width: 20, height: 200, rotation: 90 }))
  vi.mocked(api.uploadAsset).mockImplementationOnce(async () => {
    state.upsertFrame(frame('new', { y: 500 }))
    return asset
  })
  const results = await placePdfPages('c', [page('1', picture), page('2')])
  expect(results).toMatchObject([{ value: { x: 380, y: 620 } }, { value: { x: 520, y: 620 } }])
})

it('keeps upload and create failures in their original slots and undoes only what landed in one step', async () => {
  const upload = new Error('Upload failed')
  const create = new Error('Frame refused')
  vi.mocked(api.uploadAsset).mockRejectedValueOnce(upload)
  vi.mocked(api.createFrame).mockRejectedValueOnce(create)
  const progress = vi.fn()
  const results = await placePdfPages(
    'c',
    [page('A', picture), page('B'), page('C'), page('D', picture)],
    undefined,
    progress,
  )
  expect(progress.mock.calls).toEqual([[1], [2]])
  expect(results).toMatchObject([
    { status: 'rejected', reason: upload },
    { status: 'rejected', reason: create },
    { status: 'fulfilled', value: { name: 'C' } },
    { status: 'fulfilled', value: { name: 'D' } },
  ])
  expect(api.createFrame).toHaveBeenCalledTimes(3)
  expect(useStore.getState().selectedIds).toEqual(['C', 'D'])
  await undo()
  expect(api.deleteFrame).toHaveBeenCalledTimes(2)
  expect(api.deleteFrame).toHaveBeenCalledWith('C')
  expect(api.deleteFrame).toHaveBeenCalledWith('D')
})

it('does not upload or create anything for a commenter', async () => {
  const state = useStore.getState()
  state.setCanvas({ ...state.canvas!, role: 'comment' })
  const results = await placePdfPages('c', [page('1', picture), page('2')])
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(api.uploadAsset).not.toHaveBeenCalled()
  expect(api.createFrame).not.toHaveBeenCalled()
})

it.each(['page', 'visit', 'permission'])('stops queued uploads and creates on a change of %s', async (change) => {
  vi.mocked(api.uploadAsset).mockImplementationOnce(async () => {
    const state = useStore.getState()
    if (change === 'page') {
      state.setActivePage('b')
      state.setActivePage('a')
    } else if (change === 'visit') openEditorSession('c')
    else state.setCanvas({ ...state.canvas!, role: 'view' })
    state.select('keep')
    return asset
  })
  const results = await placePdfPages('c', [page('1', picture.repeat(2)), page('2')])
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(api.uploadAsset).toHaveBeenCalledTimes(1)
  expect(api.createFrame).not.toHaveBeenCalled()
  expect(useStore.getState().selectedIds).toEqual(['keep'])
  expect(editorSession().history.undo).toHaveLength(0)
})

it('does not publish an already submitted create into a later visit to the same canvas', async () => {
  vi.mocked(api.createFrame).mockImplementationOnce(async () => {
    openEditorSession('c')
    useStore.getState().select('keep')
    return frame('sent')
  })
  const results = await placePdfPages('c', [page('1')])
  expect(results).toMatchObject([{ status: 'fulfilled', value: { id: 'sent' } }])
  expect(useStore.getState().selectedIds).toEqual(['keep'])
  expect(editorSession().history.undo).toHaveLength(0)
})

it('bounds simultaneous uploads even for many pictures on one page and waits for the full import on undo', async () => {
  let active = 0
  let peak = 0
  vi.mocked(api.uploadAsset).mockImplementation(async () => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return asset
  })
  const pages = Array.from({ length: 7 }, (_, i) => page(String(i), picture.repeat(6)))
  const pending = placePdfPages('c', pages)
  await undo()
  await pending
  expect(peak).toBeLessThanOrEqual(4)
  expect(api.uploadAsset).toHaveBeenCalledTimes(42)
  expect(api.deleteFrame).toHaveBeenCalledTimes(7)
})
