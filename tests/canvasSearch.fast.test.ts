import { describe, expect, it } from 'vitest'
import type { CanvasMeta } from '../shared/types'
import { indexCanvases, searchCanvases } from '../src/lib/canvasSearch'

const spaces = [
  { id: 'a', name: 'Café Lisboa' },
  { id: 'b', name: 'Studio' },
]

function canvas(id: string, name: string, workspaceId?: string): CanvasMeta {
  return { id, name, workspaceId, createdAt: 0, updatedAt: 0, frameCount: 0 }
}

describe('canvas search', () => {
  const designs = [
    canvas('context', 'Design', 'b'),
    canvas('mixed', 'Brand', 'b'),
    canvas('words', 'Studio — new brand'),
    canvas('phrase', 'New Brand Studio'),
    canvas('prefix', 'Brand Studio · website'),
    canvas('newer', 'Brand Studio', 'a'),
    canvas('older', 'BRAND_studio', 'a'),
    canvas('different', 'Brand Studio', 'b'),
  ]
  const index = indexCanvases(designs, spaces)

  it('orders matches by title quality then keeps the incoming edit order', () => {
    expect(searchCanvases(index, '  brand  STUDIO ').map((hit) => hit.canvas.id)).toEqual([
      'newer',
      'older',
      'different',
      'prefix',
      'phrase',
      'words',
      'mixed',
    ])
    expect(searchCanvases(index, 'studio').at(-1)?.canvas.id).toBe('mixed')
    expect(searchCanvases(index, '   ')).toBe(index)
    expect(index.filter((hit) => hit.duplicate).map((hit) => hit.canvas.id)).toEqual(['newer', 'older'])
  })

  it('mixes owner and workspace with a title, including composed accents and non-Latin text', () => {
    const shared = {
      ...canvas('a_B-7', '东京 · C++', 'a'),
      ownerId: 'ana',
      people: [
        { id: 'bob', name: 'Bob' },
        { id: 'ana', name: 'Ana María' },
      ],
    }
    const items = indexCanvases([shared], spaces)
    expect(searchCanvases(items, 'Maria  cafe\u0301  东京')).toEqual(items)
    expect(searchCanvases(items, 'C++')).toEqual(items)
    expect(searchCanvases(items, 'bob')).toEqual([])
    expect(searchCanvases(items, '.*[')).toEqual([])
    expect(searchCanvases(items, '---')).toEqual([])
    expect(searchCanvases(items, '東京')).toEqual([])
  })

  it('prefers a qualified exact title to a newer partial match in the same workspace', () => {
    const items = indexCanvases([canvas('one', 'Launch · film', 'a'), canvas('two', 'Launch', 'a')], spaces)
    expect(searchCanvases(items, 'cafe launch').map((hit) => hit.canvas.id)).toEqual(['two', 'one'])
    expect(searchCanvases(items, '·')).toEqual(items.slice(0, 1))
  })

  it('distinguishes identical titles by visible folder paths and short ids', () => {
    const items = indexCanvases(
      [
        { ...canvas('canvas-12345', 'Launch', 'b'), folderPath: ['Editorial', 'Print'] },
        { ...canvas('canvas-54321', 'Launch', 'b'), folderPath: ['Editorial', 'Print'] },
        { ...canvas('canvas-56789', 'Launch', 'b'), folderPath: ['Editorial', 'Web'] },
        canvas('invite', 'Launch', 'b'),
      ],
      spaces,
    )
    expect(searchCanvases(items, 'studio editorial launch print')).toEqual(items.slice(0, 2))
    expect(searchCanvases(items, '#54321')).toEqual(items.slice(1, 2))
    expect(searchCanvases(items, 'launch web')).toEqual(items.slice(2, 3))
  })

  it('looks up links only within the given list, using case-sensitive canvas ids', () => {
    const items = indexCanvases([canvas('ab_C-7', 'Proof'), canvas('other', 'ab_C-7 proposal')], [])
    expect(searchCanvases(items, 'https://tondo.test/c/ab_C-7?page=2#frame')).toEqual(items.slice(0, 1))
    expect(searchCanvases(items, '/c/ab_c-7')).toEqual([])
    expect(searchCanvases(items, '/c/private')).toEqual([])
  })
})
