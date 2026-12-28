import { expect, it } from 'vitest'
import { pageDestinations } from '../src/lib/pageDestinations'

const mobile = { id: 'm', name: 'Mobile / Billing' }
const desktop = { id: 'd', name: 'Desktop' }
const copy = { id: 'c', name: 'Mobile / Billing' }
const pages = [mobile, desktop, copy]

it('keeps empty pages and counts legacy frames on the first page', () => {
  const frames = [{ id: 'old', name: 'Home' }]
  expect(pageDestinations(pages, frames, '  ')).toEqual([
    { page: mobile, position: 1, count: 1, preview: ['Home'] },
    { page: desktop, position: 2, count: 0, preview: [] },
    { page: copy, position: 3, count: 0, preview: [] },
  ])
  expect(pageDestinations(pages, frames, 'desk')).toEqual([{ page: desktop, position: 2, count: 0, preview: [] }])
  expect(pageDestinations([], frames, '')).toEqual([])
})

it('prefers names found on fewer pages even when repeated on the same page', () => {
  const frames = [
    { id: '1', pageId: 'm', name: 'Home' },
    { id: '2', pageId: 'm', name: 'Cart' },
    { id: '3', pageId: 'm', name: 'Receipt' },
    { id: '4', pageId: 'm', name: 'Receipt' },
    { id: '5', pageId: 'd', name: 'Home' },
    { id: '6', pageId: 'c', name: 'Home' },
    { id: '7', pageId: 'c', name: 'Cart' },
    { id: '8', pageId: 'c', name: 'Refund' },
  ]
  expect(pageDestinations(pages, frames, 'billing mobile')).toEqual([
    { page: mobile, position: 1, count: 4, preview: ['Receipt', 'Cart'] },
    { page: copy, position: 3, count: 3, preview: ['Refund', 'Cart'] },
  ])
})

it('puts a matching frame first and never combines unrelated frame names to satisfy a query', () => {
  const frames = [
    { id: '1', pageId: 'm', name: 'Success' },
    { id: '2', pageId: 'm', name: 'State' },
    { id: '3', pageId: 'd', name: 'Success state' },
    { id: '4', pageId: 'c', name: 'Invoice' },
    { id: '5', pageId: 'c', name: 'Tax' },
    { id: '6', pageId: 'c', name: 'Succéss state' },
  ]
  expect(pageDestinations(pages, frames, '  STATE\tbílling   success ')).toEqual([
    { page: copy, position: 3, count: 3, preview: ['Succéss state', 'Invoice'] },
  ])
  expect(pageDestinations(pages, frames, 'success state').map((row) => row.position)).toEqual([2, 3])
})
