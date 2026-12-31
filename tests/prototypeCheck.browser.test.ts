import { pathToFileURL } from 'node:url'
import { expect, inject, it } from 'vitest'
import { testPrototype } from '../server/prototypeCheck.ts'
import type { Canvas, Frame } from '../shared/types.ts'
import { findBrowserPath } from '../server/screenshot.ts'

const frame = (id: string, html: string, width: number): Frame => ({
  id,
  canvasId: 'board',
  name: id,
  html: '<!doctype html><html><body>' + html + '</body></html>',
  x: 0,
  y: 0,
  width,
  height: 1600,
  createdAt: 0,
  updatedAt: 1,
  updatedBy: 'test',
})

it.skipIf(!findBrowserPath()).for([390, 1440])(
  'checks state across scaled screens at %i px and starts each check empty',
  async (width) => {
    const dist = pathToFileURL(inject('browserRig')!.builtDir + '/')
    const canvas: Canvas = {
      id: 'board',
      name: 'shop',
      createdAt: 0,
      updatedAt: 0,
      frames: [
        frame(
          'shop',
          `<input id="qty"><button id="add" data-tondo-on="click" data-tondo-action="navigate:cart">Add</button>
 <output id="saved"></output><script>
 saved.textContent=sessionStorage.getItem('qty')||'empty'
 add.onclick=()=>sessionStorage.setItem('qty',qty.value)
 </script>`,
          width,
        ),
        frame(
          'cart',
          `<p id="count"></p><button id="back" data-tondo-on="click" data-tondo-action="navigate:shop">Continue</button>
 <script>count.textContent=sessionStorage.getItem('qty')</script>`,
          width,
        ),
      ],
    }
    const steps: Parameters<typeof testPrototype>[1]['steps'] = [
      { frame_id: 'shop', selector: '#saved', action: 'expect', value: 'empty' },
      { frame_id: 'shop', selector: '#qty', action: 'fill', value: '2' },
      { frame_id: 'shop', selector: '#add', action: 'click' },
      { frame_id: 'cart', selector: '#count', action: 'expect', value: '2' },
      { frame_id: 'cart', selector: '#back', action: 'click' },
      { frame_id: 'shop', selector: '#saved', action: 'expect', value: '2' },
    ]
    const result = await testPrototype(canvas, { steps }, dist)
    expect(result.data.observations.map((o) => o.text)).toEqual(['empty', '2', '2'])
    await expect(testPrototype(canvas, { steps: steps.slice(0, 1) }, dist)).resolves.toMatchObject({
      data: { passed: true },
    })
    if (width === 390)
      await expect(testPrototype(canvas, { steps: [{ ...steps[0]!, value: 'wrong' }] }, dist)).rejects.toThrow(
        'failed at step 1',
      )
  },
)
