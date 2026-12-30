import { expect, it } from 'vitest'
import type { Frame } from '../shared/types'
import { editFocus, scopedFocus } from '../server/agentFocus'

const frame = (html: string): Frame => ({
  id: 'f',
  canvasId: 'c',
  name: 'Screen',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  html,
  createdAt: 1,
  updatedAt: 2,
  rendered: 3,
  updatedBy: 'agent',
})

it('anchors a change to its exact occurrence and prefers stamped IDs when available', () => {
  const html = '<main><p>Price</p><p>Price</p><p data-tondo-id="hero01">Sale</p></main>'
  const offset = html.lastIndexOf('Price')
  expect(editFocus(frame(html), offset, offset + 5)).toEqual({
    kind: 'element',
    selector: 'body:nth-of-type(1) > main:nth-of-type(1) > p:nth-of-type(2)',
    updatedAt: 2,
    rendered: 3,
  })
  const at = html.indexOf('Sale')
  expect(editFocus(frame(html), at, at + 4)).toEqual(scopedFocus(frame(html), { elementId: 'hero01' }))
  expect(scopedFocus(frame(html), { x: 0, y: 42 })).toMatchObject({ kind: 'read', point: { x: 0, y: 42 } })
})

it('does not jump to a deleted element’s next sibling or inspect a large or nonvisual document', () => {
  const html = '<body><p>Survivor</p></body>'
  expect(editFocus(frame(html), 6, 6)).toBeUndefined()
  expect(editFocus(frame('<style>p{color:red}</style><p>Price</p>'), 15, 18)).toBeUndefined()
  expect(editFocus(frame('<p>' + 'x'.repeat(100000) + '</p>'), 10, 11)).toBeUndefined()
})
