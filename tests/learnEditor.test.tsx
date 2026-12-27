// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LearnAttempt, LearnLesson } from '../shared/learn'
import { LearnLaunch } from '../src/components/learn/LearnLaunch'
import { LessonPanel } from '../src/components/learn/LessonPanel'
import { canvasPrompt } from '../src/lib/canvasPrompt'
import { lessonPrompt } from '../src/components/learn/lessonPrompt'

vi.mock('../src/lib/store', () => ({ useStore: () => 3 }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const lesson: LearnLesson = {
  slug: 'fixture',
  version: 2,
  title: 'Test lesson',
  summary: '',
  scope: 'platform',
  date: '2026-01-02',
  course: 'Test',
  module: 'Test',
  courseOrder: 1,
  moduleOrder: 1,
  lessonOrder: 1,
  settings: 'Test settings',
  whopUrl: '',
  effort: 'high',
  model: 'test-model',
  assets: ['https://example.test/asset'],
  references: ['https://example.test/reference'],
  prompts: ['Line one\n\nLine two', 'Next prompt'],
  expectedElements: ['Element'],
  criteria: ['Criterion'],
  template: null,
  brand: null,
}
const attempt: LearnAttempt = { slug: lesson.slug, canvasId: 'private', checked: [], completed: false, version: 1 }
const request = vi.fn<typeof fetch>()
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('fetch', request)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  history.replaceState(null, '', '/learn/fixture')
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  request.mockReset()
  history.replaceState(null, '', '/')
})
function button(label: string) {
  const match = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes(label))
  if (!match) throw Error('Missing button ' + label)
  return match
}

it('keeps multiline prompts intact and gives the connected client only the requested prompt and materials', () => {
  const text = lessonPrompt(attempt.canvasId, lesson, lesson.prompts[0]!)
  expect(text.startsWith(canvasPrompt('private'))).toBe(true)
  for (const item of [
    lesson.prompts[0]!,
    ...lesson.assets,
    ...lesson.references,
    ...lesson.expectedElements,
    ...lesson.criteria,
  ])
    expect(text).toContain(item)
  expect(text).not.toContain(lesson.prompts[1]!)
})

it('resumes the previous version without creating a canvas', async () => {
  await act(async () => root.render(<LearnLaunch lesson={lesson} attempt={attempt} />))
  await act(async () => button('Resume v1').click())
  expect(request).not.toHaveBeenCalled()
  expect(location.pathname + location.search).toBe('/c/private?lesson=1')
})

it('retries a restart with one request id and opens the returned canvas', async () => {
  request
    .mockRejectedValueOnce(Error('lost response'))
    .mockResolvedValueOnce(Response.json({ ...attempt, canvasId: 'new', version: 2 }))
  await act(async () => root.render(<LearnLaunch lesson={lesson} attempt={attempt} />))
  await act(async () => button('Start over').click())
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Try again')
  await act(async () => button('Start over').click())
  const [first, second] = request.mock.calls
  expect(first![0]).toBe('/api/tondo/learn/start/fixture')
  expect(JSON.parse(String(first![1]!.body))).toEqual({ version: 2, requestId: expect.any(String), restart: true })
  expect(first![1]!.body).toBe(second![1]!.body)
  expect(location.pathname).toBe('/c/new')
})

it('keeps automatically detected frames separate from checks and explicit completion', async () => {
  history.replaceState(null, '', '/c/private?lesson=1')
  request
    .mockResolvedValueOnce(Response.json({ lesson: { ...lesson, version: 1 }, attempt }))
    .mockResolvedValueOnce(Response.json({ ...attempt, checked: [0] }))
    .mockResolvedValueOnce(Response.json({ ...attempt, checked: [0], completed: true }))
  await act(async () => root.render(<LessonPanel canvasId="private" hidden={false} onConnect={vi.fn()} />))
  expect(document.body.textContent).toContain('Detected on this canvas · 3 frames')
  expect(button('Mark complete').disabled).toBe(true)
  await act(async () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(button('Mark complete').disabled).toBe(false)
  await act(async () => button('Mark complete').click())
  expect(request.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
    { checked: [0], completed: false },
    { checked: [0], completed: true },
  ])
  expect(button('Reopen')).toBeTruthy()
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click())
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await act(async () => button('Lesson').click())
  expect(button('Reopen')).toBeTruthy()
})

it('starts a new blank attempt on the published version without passing identity or workspace fields', async () => {
  request.mockResolvedValueOnce(Response.json({ ...attempt, version: 2 }))
  await act(async () => root.render(<LearnLaunch lesson={lesson} attempt={null} />))
  await act(async () => button('Start exercise').click())
  expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({
    version: 2,
    requestId: expect.any(String),
    restart: false,
  })
  expect(location.pathname).toBe('/c/private')
})

it('does not show lesson controls on an unrelated canvas', async () => {
  history.replaceState(null, '', '/c/other')
  request.mockResolvedValueOnce(Response.json(null))
  await act(async () => root.render(<LessonPanel canvasId="other" hidden={false} onConnect={vi.fn()} />))
  expect(container.childElementCount).toBe(0)
})
