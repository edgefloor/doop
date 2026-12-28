// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TemplatePublish } from '../shared/tondoTemplates'
import { resourceChoices, type BrandApplication } from '../shared/tondoResources'
import { BrandPicker } from '../src/components/templates/BrandPicker'
import { TemplatePublisher } from '../src/components/templates/TemplatePublisher'
import { TemplateDetail } from '../src/components/templates/TemplateDetail'
import { TemplateContents } from '../src/components/templates/TemplateContents'
import { templatesPath } from '../src/lib/tondoTemplates'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('preserves the workspace when browsing and selecting a subset of a source canvas', async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      pages: [
        { id: 'a', name: 'Drafts' },
        { id: 'b', name: 'Course' },
      ],
      frames: [
        { id: 'x', name: 'Scratch', pageId: 'a', width: 320, height: 480 },
        { id: 'y', name: 'Screens', pageId: 'a', width: 320, height: 480 },
        { id: 'z', name: 'Exercise', pageId: 'b', width: 320, height: 480 },
      ],
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const changed = vi.fn()
  function Contents() {
    const [selection, setSelection] = useState<TemplatePublish['selection']>()
    return (
      <TemplateContents
        busy={false}
        onBusy={vi.fn()}
        workspaceId="ws+1"
        canvasId="mine"
        selection={selection}
        onChange={(next) => {
          setSelection(next)
          changed(next)
        }}
        onCover={vi.fn()}
      />
    )
  }
  expect(templatesPath('ws+1')).toBe('/templates?workspaceId=ws%2B1')
  expect(templatesPath()).toBe('/templates')
  await act(async () => root.render(<Contents />))
  expect(fetch).toHaveBeenCalledWith('/api/tondo/templates/source/mine?workspaceId=ws%2B1', expect.anything())
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
  expect(boxes).toHaveLength(5)
  await act(async () => boxes[0]!.click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['b'], frameIds: ['z'] })
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Use Scratch as cover"]')?.disabled).toBe(true)
  await act(async () => boxes[2]!.click())
  expect(changed).toHaveBeenLastCalledWith({ pageIds: ['b', 'a'], frameIds: ['z', 'y'] })
})

const brand: BrandApplication = { kit: { id: 'kit', version: 3 }, mode: 'linked' }

it('keeps standalone publishing free of kit controls and warns for an unavailable pin', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetch)
  await act(async () => root.render(<BrandPicker workspaceId={null} onChange={vi.fn()} />))
  expect(fetch).toHaveBeenCalledWith(resourceChoices.brands, expect.anything())
  expect(container.textContent).toBe('')
  await act(async () => root.render(<BrandPicker workspaceId={null} defaultKit={brand} onChange={vi.fn()} />))
  expect(container.textContent).toContain('v3 is unavailable')
})

it('keeps a pinned kit when the student switches from linked to copy', async () => {
  const fetch = vi.fn(async () =>
    Response.json({ items: [{ ...brand.kit, name: 'Studio', visibility: 'organization' }] }),
  )
  vi.stubGlobal('fetch', fetch)
  const onChange = vi.fn()
  await act(async () => root.render(<BrandPicker workspaceId="org" defaultKit={brand} onChange={onChange} />))
  expect(fetch).toHaveBeenCalledWith(resourceChoices.brands + '?workspaceId=org', expect.anything())
  expect(container.textContent).toContain('Studio')
  const copy = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Copy kit')
  await act(async () => copy!.click())
  expect(onChange).toHaveBeenCalledWith({ kit: brand.kit, mode: 'copy' })
})

it('publishes the exact frames reviewed in the dialog without a brand provider', async () => {
  const submitted = vi.fn()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === resourceChoices.brands) return new Response(null, { status: 404 })
    if (url.endsWith('source/project'))
      return Response.json({
        pages: [{ id: 'p', name: 'Page' }],
        frames: [
          { id: 'first', pageId: 'p', name: 'Exercise', width: 320, height: 480 },
          { id: 'draft', pageId: 'p', name: 'Secret', width: 320, height: 480 },
        ],
      })
    if (init.method === 'POST') {
      const input = JSON.parse(String(init.body))
      submitted(input)
      return Response.json({ ...input, id: 'lesson', version: 1 })
    }
    return Response.json({ items: [], scopes: ['personal'] })
  })
  await act(async () =>
    root.render(<TemplatePublisher workspaceId={null} canvas={{ id: 'project', name: 'Site' }} onClose={vi.fn()} />),
  )
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const checks = dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
  expect(checks).toHaveLength(3)
  await act(async () => checks[2]!.click())
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
  expect(submitted).toHaveBeenCalledWith({
    name: 'Site',
    canvasId: 'project',
    visibility: 'personal',
    category: '',
    description: '',
    tags: [],
    cover: null,
    selection: { pageIds: ['p'], frameIds: ['first'] },
  })
  expect(document.body.textContent).toContain('Site · v1')
})

const item = {
  id: 'design',
  name: 'First',
  version: 1,
  category: '',
  description: '',
  tags: [],
  cover: null,
  pages: ['Page'],
  frames: ['Intro'],
  visibility: 'platform' as const,
  canPublish: false,
}

it('retries an interrupted launch with the same request ID and chosen historical version', async () => {
  const posted: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === resourceChoices.brands) return Response.json({ items: [] })
    if (url === '/api/tondo/templates/design/1/preview')
      return Response.json({
        canCopy: true,
        pages: [{ id: 'p', name: 'Page' }],
        frames: [{ id: 'f', pageId: 'p', name: 'Intro', width: 390, height: 844 }],
      })
    posted.push(String(init.body))
    return Response.json({ error: 'Try again' }, { status: 409 })
  })
  await act(async () =>
    root.render(
      <TemplateDetail
        workspaceId={null}
        versions={[{ ...item, name: 'Second', version: 2 }, item]}
        selected={item}
        onClose={vi.fn()}
      />,
    ),
  )
  const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type=submit]')!
  await act(async () => submit.click())
  await act(async () => submit.click())
  expect(posted).toHaveLength(2)
  expect(posted[0]).toEqual(posted[1])
  expect(JSON.parse(posted[0]!)).toEqual({
    template: { id: 'design', version: 1 },
    name: 'First',
    requestId: expect.any(String),
  })
})

it('checks the workspace on retry and keeps a restricted preview searchable without creating', async () => {
  let attempts = 0
  const calls = vi.fn(async (url: string) => {
    if (url === resourceChoices.brands + '?workspaceId=ws%2B1') return Response.json({ items: [] })
    expect(url).toBe('/api/tondo/templates/design/1/preview?workspaceId=ws%2B1')
    if (!attempts++) return new Response(null, { status: 403 })
    return Response.json({
      canCopy: false,
      pages: [{ id: 'p', name: 'Page' }],
      frames: Array.from({ length: 6 }, (_, i) => ({
        id: 'f' + i,
        name: 'Intro ' + i,
        pageId: 'p',
        width: 320,
        height: 480,
      })),
    })
  })
  vi.stubGlobal('fetch', calls)
  await act(async () =>
    root.render(<TemplateDetail workspaceId="ws+1" versions={[item]} selected={item} onClose={vi.fn()} />),
  )
  const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
  expect(dialog.querySelector('[role=alert]')?.textContent).toContain('version is unavailable')
  expect(dialog.querySelector<HTMLButtonElement>('[type=submit]')?.disabled).toBe(true)
  await act(async () => dialog.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  expect(dialog.textContent).toContain('doesn’t allow private copies')
  const search = dialog.querySelector<HTMLInputElement>('input[type=search]')!
  expect(search.disabled).toBe(false)
  expect(search.closest('fieldset[disabled]')).toBeNull()
  expect(dialog.querySelector('[type=checkbox], [type=submit]')).toBeNull()
  expect(attempts).toBe(2)
})

it('prevents a copy when the pinned kit is unavailable', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === resourceChoices.brands) return Response.json({ items: [] })
    return Response.json({
      canCopy: true,
      pages: [{ id: 'p', name: 'Page' }],
      frames: [{ id: 'f', pageId: 'p', name: 'Intro', width: 320, height: 480 }],
    })
  })
  const pinned = { ...item, brand }
  await act(async () =>
    root.render(<TemplateDetail workspaceId={null} versions={[pinned]} selected={pinned} onClose={vi.fn()} />),
  )
  const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
  expect(dialog.textContent).toContain('v3 is unavailable')
  expect(dialog.querySelector<HTMLButtonElement>('[type=submit]')?.disabled).toBe(true)
})
