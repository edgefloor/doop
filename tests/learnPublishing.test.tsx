// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { learnApi, type LearnDashboard, type LearnDraft, type LearnEntry } from '../shared/learn'
import { resourceChoices } from '../shared/tondoResources'
import { req } from '@/lib/api'
import LearnPage from '../src/pages/learn/LearnPage'

vi.mock('@/components/AppRail', () => ({ AppRail: () => null, railLayout: '' }))
vi.mock('@/lib/api', () => ({ req: vi.fn(), ApiError: class extends Error {} }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const draft: LearnDraft = {
  slug: 'test-lesson',
  scope: 'organization',
  title: 'Fixture',
  summary: 'Test summary',
  course: 'C',
  module: 'M',
  courseOrder: 1,
  moduleOrder: 1,
  lessonOrder: 1,
  whopUrl: 'https://whop.com/test',
  model: 'test-model',
  effort: 'high',
  settings: 'Test settings',
  date: '2026-01-02',
  assets: ['https://example.test/asset'],
  references: [],
  prompts: ['First\n\n  Indented', 'Second'],
  expectedElements: ['Expected'],
  criteria: ['Check'],
  template: { id: 'template', version: 7 },
  brand: null,
}
const lesson = { ...draft, version: 2 }
const entry: LearnEntry = { workspaceId: 'one', draft, publishedVersion: 2, started: 5, completed: 3 }
const dashboard: LearnDashboard = {
  entries: [entry],
  scopes: ['organization'],
  workspaces: [{ id: 'one', name: 'First' }],
  providers: { templates: true, brands: true },
}
const request = vi.mocked(req)
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  request.mockReset()
  history.replaceState(null, '', '/')
})
async function show(path: string) {
  history.replaceState(null, '', path)
  await act(async () => root.render(<LearnPage />))
}

function changeSlug(value: string) {
  const slug = host.querySelector<HTMLInputElement>('#slug')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(slug, value)
    slug.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === text)
  if (!button) throw Error('Missing button ' + text)
  await act(async () => button.click())
}

it('groups courses and modules by order, links by slug and hides instructor actions from learners', async () => {
  request.mockResolvedValueOnce({
    lessons: [
      { ...lesson, slug: 'last-course', course: 'A', courseOrder: 2 },
      { ...lesson, slug: 'last-module', module: 'A', moduleOrder: 2 },
      { ...lesson, slug: 'second', lessonOrder: 2 },
      lesson,
    ],
    scopes: [],
    attempts: [{ slug: lesson.slug, completed: true, version: 1, canvasId: 'private', checked: [0] }],
  })
  await show('/learn')
  expect([...host.querySelectorAll('a')].map((a) => a.pathname)).toEqual([
    '/learn/test-lesson',
    '/learn/second',
    '/learn/last-module',
    '/learn/last-course',
  ])
  expect(host.textContent).toContain('Completed 1 / 3')
  expect(host.textContent).not.toContain('Instructor dashboard')
  expect(host.innerHTML).not.toContain('private')
})

it('shows the published brief and resumes the pinned attempt without loading a design', async () => {
  request.mockResolvedValueOnce({
    lessons: [lesson],
    attempts: [{ slug: lesson.slug, completed: false, version: 1, canvasId: 'private', checked: [] }],
    scopes: [],
  })
  await show('/learn/test-lesson')
  expect(request.mock.calls.map(([url]) => url)).toEqual([learnApi.catalog])
  for (const text of [
    'Resume v1',
    'Start over with v2',
    'template · v7',
    draft.model,
    draft.settings,
    ...draft.prompts,
    ...draft.expectedElements,
    ...draft.criteria,
  ])
    expect(host.textContent).toContain(text)
  expect(host.querySelector('a')?.href).toBe(draft.whopUrl)
})

it('previews a draft without launching, preserves prompt formatting and publishes only on confirmation', async () => {
  request.mockImplementation(async (url, init) => {
    if (url === learnApi.instructor)
      return { ...dashboard, workspaces: [{ id: 'two', name: 'Second' }, ...dashboard.workspaces] }
    if (url === learnApi.instructor + '?workspaceId=one' && init?.method === 'POST')
      return { ...entry, publishedVersion: 3 }
    if (url === resourceChoices.templates)
      return { items: [{ ...draft.template, visibility: 'platform', name: 'Pinned' }] }
    if (url === resourceChoices.brands)
      return { items: [{ id: 'secret', visibility: 'organization', version: 1, name: 'Personal' }] }
    throw Error('Unexpected request ' + url)
  })
  await show('/learn/instructor')
  expect(host.textContent).toContain('Started 5 · Completed 3')
  await click('Edit draft')
  expect(host.textContent).toContain('Pinned · v7')
  expect(host.textContent).not.toContain('Brand kit')
  expect(host.querySelector<HTMLInputElement>('#slug')?.readOnly).toBe(true)
  await click('Preview')
  const dialog = document.querySelector('[role=dialog]')
  expect(dialog?.textContent).toContain(draft.prompts[0])
  expect(dialog?.textContent).not.toContain('Start exercise')
  await act(async () => dialog?.querySelector('button')?.click())
  await click('Publish v3')
  expect(document.querySelector('[data-slot=confirm-dialog]')?.textContent).toContain('First')
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  await click('Publish')
  const writes = request.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({ draft, publish: true })
  expect(host.textContent).toContain('Published · v3')
})

it('allows an incomplete draft, prevents reusing an existing link and keeps it out of the published list', async () => {
  request.mockImplementation(async (url, init) => {
    if (url === learnApi.instructor && !init?.method)
      return { ...dashboard, providers: { templates: false, brands: false } }
    if (url !== learnApi.instructor + '?workspaceId=one') throw Error('Unexpected request ' + url)
    return {
      workspaceId: 'one',
      draft: JSON.parse(String(init?.body)).draft,
      started: 0,
      completed: 0,
      publishedVersion: null,
    }
  })
  await show('/learn/instructor')
  await click('New lesson')
  changeSlug(draft.slug)
  await click('Save draft')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('link is in use')
  changeSlug('first-draft')
  await click('Publish v1')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('before publishing')
  await click('Save draft')
  const writes = request.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({
    draft: { slug: 'first-draft', prompts: [] },
    publish: false,
  })
  expect(request).toHaveBeenCalledTimes(2)
  expect(host.textContent).toContain('Draft saved')
  expect(host.querySelector('a[href="/learn/first-draft"]')).toBeNull()
})

it('offers a workspace picker for a new organization lesson on a multi-workspace installation', async () => {
  request.mockResolvedValueOnce({
    ...dashboard,
    entries: [],
    workspaces: [...dashboard.workspaces, { id: 'two', name: 'Second' }],
    providers: { templates: false, brands: false },
  })
  await show('/learn/instructor')
  await click('New lesson')
  const picker = host.querySelector<HTMLButtonElement>('[aria-label="Workspaces"]')!
  expect(picker).not.toBeNull()
  expect(host.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true)
  expect(request.mock.calls.map(([url]) => url)).toEqual([learnApi.instructor])
  changeSlug('workspace-draft')
  await act(async () => picker.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (item) => item.textContent === 'Second',
  )
  expect(option).toBeDefined()
  await act(async () => option?.click())
  request.mockResolvedValueOnce({
    ...entry,
    workspaceId: 'two',
    draft: { ...draft, slug: 'workspace-draft' },
    publishedVersion: null,
  })
  await click('Save draft')
  expect(request.mock.calls[1]?.[0]).toBe(learnApi.instructor + '?workspaceId=two')
})
