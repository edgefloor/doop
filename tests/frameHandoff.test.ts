// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { handoff } from '../src/frame-runtime/handoff'
import { hoverProbe, measure, probe } from '../src/frame-runtime/hit'
import { inspectHandoff, registerFrameWindow, unregisterFrameWindow } from '../src/lib/frameBridge'

afterEach(() => {
  document.body.replaceChildren()
  Reflect.deleteProperty(document, 'elementsFromPoint')
  vi.restoreAllMocks()
})

/* happy-dom has no layout engine. Supply the CSSOM strings a browser
   reports, including shorthands it cannot express in a single value. */
function read(values: Record<string, string>, content = '') {
  document.body.innerHTML = `<main data-tondo-locked><div id="target" class="card promo">${content}</div></main>`
  const el = document.querySelector('#target')!
  const cs = getComputedStyle(el)
  vi.spyOn(cs, 'getPropertyValue').mockImplementation((name) => values[name] ?? '')
  vi.spyOn(globalThis, 'getComputedStyle').mockReturnValue(cs)
  const before = document.body.innerHTML
  const info = handoff('#target')
  expect(document.body.innerHTML).toBe(before)
  expect(info).toMatchObject({ tag: 'div', id: 'target', classes: ['card', 'promo'], locked: true })
  return info!
}

it('reads asymmetric grid, spacing, corners and borders from computed CSS under a lock', () => {
  const info = read({
    display: 'grid',
    width: '240.015625px',
    'grid-template-columns': '80px 147.515625px',
    gap: '8px 12.5px',
    padding: '4px 12px 0px 8px',
    margin: '-2.5px 0px',
    'border-radius': '5px 12px 0px 20% / 10px 24px 0px 20%',
    'border-top-width': '1px',
    'border-top': '1px solid rgb(1, 2, 3)',
    'border-right-width': '2.5px',
    'border-right': '2.5px dashed rgb(4, 5, 6)',
    'box-shadow': 'rgba(0, 0, 0, 0.2) 1px 2px 6px 0px, rgb(2, 3, 4) 0px 1px 0px inset',
  })
  expect(info.layout).toEqual([
    { property: 'display', value: 'grid' },
    { property: 'width', value: '240.015625px' },
    { property: 'grid-template-columns', value: '80px 147.515625px' },
  ])
  expect(info.spacing).toEqual([
    { property: 'padding', value: '4px 12px 0px 8px' },
    { property: 'margin', value: '-2.5px 0px' },
    { property: 'gap', value: '8px 12.5px' },
  ])
  expect(info.appearance).toEqual([
    { property: 'border-top', value: '1px solid rgb(1, 2, 3)' },
    { property: 'border-right', value: '2.5px dashed rgb(4, 5, 6)' },
    { property: 'border-radius', value: '5px 12px 0px 20% / 10px 24px 0px 20%' },
    { property: 'box-shadow', value: 'rgba(0, 0, 0, 0.2) 1px 2px 6px 0px, rgb(2, 3, 4) 0px 1px 0px inset' },
  ])
  expect(info.typography).toEqual([])
})

it('keeps individual values when a shorthand is empty and reads the selected text element', () => {
  const info = read(
    {
      display: 'inline-flex',
      'flex-direction': 'column',
      'align-items': 'flow-start',
      'row-gap': 'normal',
      'column-gap': '5.5px',
      'padding-top': '0px',
      'padding-bottom': '2px',
      'border-bottom-left-radius': '4px 8px',
      'background-image': 'linear-gradient(90deg, red, blue)',
      'font-family': '"Font 2.1234px", sans-serif',
      'font-weight': '600',
      'font-style': 'normal',
      'line-height': '22px',
      'letter-spacing': '-0.25px',
    },
    'Pay now',
  )
  expect(info.layout).toContainEqual({ property: 'flex-direction', value: 'column' })
  expect(info.layout).toContainEqual({ property: 'align-items', value: 'flex-start' })
  expect(info.spacing).toEqual([
    { property: 'padding-bottom', value: '2px' },
    { property: 'column-gap', value: '5.5px' },
  ])
  expect(info.appearance).toEqual([
    { property: 'background-image', value: 'linear-gradient(90deg, red, blue)' },
    { property: 'border-bottom-left-radius', value: '4px 8px' },
  ])
  expect(info.typography).toEqual([
    { property: 'font-family', value: '"Font 2.1234px", sans-serif' },
    { property: 'font-weight', value: '600' },
    { property: 'line-height', value: '22px' },
    { property: 'letter-spacing', value: '-0.25px' },
  ])
})

it('omits URLs, implementation styles, irrelevant container properties and defaults', () => {
  const info = read({
    display: 'block',
    position: 'static',
    'background-color': 'rgba(0, 0, 0, 0)',
    'background-image': 'linear-gradient(red, blue), url("data:image/png;base64,test")',
    'background-size': 'cover',
    filter: 'blur(3px) URL("#shadow")',
    'box-shadow': 'none',
    'border-radius': '0px',
    opacity: '1',
    'flex-direction': 'column',
    gap: '10px',
    margin: '0px',
    padding: '0px',
    cursor: 'crosshair',
    zoom: '3',
    '--internal': 'secret',
  })
  expect(info.layout).toEqual([{ property: 'display', value: 'block' }])
  expect(info.spacing).toEqual([])
  expect(info.appearance).toEqual([])
  expect(handoff('#missing')).toBeNull()
  expect(handoff('[')).toBeNull()
})

it('viewer hover and click reach a locked child while editor hits still pass through it', () => {
  document.body.innerHTML = '<div id="behind"></div><div data-tondo-locked><b id="front">Pay</b></div>'
  const front = document.querySelector('#front')!
  const behind = document.querySelector('#behind')!
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(front)
  // happy-dom implements elementFromPoint but not its plural form.
  document.elementsFromPoint = () => [front, behind]
  expect(hoverProbe(1, 2, [], true)?.selector).toBe('#front')
  expect(probe(1, 2, true, [], true)).toMatchObject({ selector: '#front', locked: true })
  expect(measure('#behind', 1, 2, [], true)?.over).toEqual(expect.any(Object))
  expect(measure('#behind', 1, 2, [])?.over).toBeNull()
  expect(hoverProbe(1, 2, [])?.selector).toBe('#behind')
  expect(probe(1, 2, true, [])?.selector).toBe('#behind')
})

it('asks only the mounted frame for the handoff snapshot', async () => {
  expect(await inspectHandoff('f', '#target')).toBeNull()
  registerFrameWindow('f', window)
  try {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
    const result = inspectHandoff('f', '#target')
    const request = post.mock.calls[0]![0]
    expect(request).toMatchObject({ type: 'tondo:handoff', selector: '#target' })
    const info = read({ display: 'block' })
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: { type: 'tondo:handoff-result', reqId: request.reqId, info },
      }),
    )
    expect(await result).toEqual(info)
  } finally {
    unregisterFrameWindow('f', window)
  }
})
