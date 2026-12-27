import { describe, expect, it, vi } from 'vitest'

vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveActivity: () => {},
  saveFrameVersion: () => {},
  saveTask: () => {},
  saveComponent: () => {},
  deleteComponent: () => {},
}))

import * as actions from '../server/actions.ts'
import { healPartialHtml } from '../server/actions.ts'
import { blankComponent } from '../server/components.ts'
import { store } from '../server/store.ts'
import { indexOfAscii, lastIndexOfAscii } from '../shared/asciiSearch.ts'
import { USE_TAG } from '../shared/components.ts'
import type { Actor } from '../shared/types.ts'
import { TONDO_ATTR } from '../shared/tondoAttrs.ts'

/* "İ" (U+0130) lowercases to two code units: offsets found in a lowercased copy of a frame
   pointed one character past every match after it (agent reports, 2026-11-11, Turkish UI) */
const actor = { name: 'Tester', kind: 'user', color: '#000', clientId: 'x' } as unknown as Actor
const doc = (body: string) => `<!doctype html><html><head><style></style></head><body>${body}</body></html>`

function canvasWithButton() {
  const canvas = store.createCanvas('unicode', 'owner-unicode')
  const def = blankComponent({ name: 'Buton', by: 'Tester' })
  store.saveComponent(canvas.id, def)
  const main = actions.createFrame(canvas.id, { name: 'Buton main', html: '' }, actor)!
  actions.updateFrame(
    main.id,
    { html: doc(`<button ${TONDO_ATTR.component}="${def.id}"><span data-tondo-prop="label">Aç</span></button>`) },
    actor,
  )
  return { canvas, def }
}

describe('a frame with a Turkish capital dotted I', () => {
  it('expands every <tondo-use>, those after the character included', () => {
    const { canvas, def } = canvasWithButton()
    const page = actions.createFrame(canvas.id, { name: 'Sayfa', html: '' }, actor)!
    actions.updateFrame(
      page.id,
      {
        html: doc(
          '<tondo-use component="Buton" label="Önce"></tondo-use><p>İş bulma</p>' +
            '<tondo-use component="Buton" label="İş emrini aç"></tondo-use><tondo-use component="Buton" label="İptal"></tondo-use>',
        ),
      },
      actor,
    )
    const html = store.getFrame(page.id)!.html
    expect(html).not.toContain(`<${USE_TAG}`)
    expect(html.split(`${TONDO_ATTR.instance}="${def.id}"`)).toHaveLength(4)
    expect(html).toContain('İş emrini aç')
    expect(html).toContain('İptal')
    expect(html).not.toContain('&lt;')
  })

  it('drops a half-written script at its start when streaming', () => {
    expect(healPartialHtml('<p>İstanbul</p><script>let a = 1')).toBe('<p>İstanbul</p>')
    expect(healPartialHtml('<p>İstanbul</p><style>p{color:red}')).toBe('<p>İstanbul</p><style>p{color:red}</style>')
  })
})

describe('the ASCII search', () => {
  it('ignores case and gives offsets into the string it was given', () => {
    const text = 'İİ<TONDO-USE x></Tondo-Use>'
    expect(indexOfAscii(text, '<tondo-use')).toBe(2)
    expect(indexOfAscii(text, '</tondo-use')).toBe(text.indexOf('</Tondo-Use'))
    expect(lastIndexOfAscii(text, '<tondo-use')).toBe(2)
    expect(indexOfAscii(text, '<tondo-use', 3)).toBe(-1)
  })

  it('folds an ASCII letter to its other case only', () => {
    /* "ſ" uppercases to S and the Kelvin sign lowercases to k: neither is the ASCII letter */
    expect(indexOfAscii('<ſcript><script>', '<script')).toBe(8)
    expect(indexOfAscii('<tondo-uKe>', '<tondo-uke')).toBe(-1)
    expect(lastIndexOfAscii('<script><ſcript>', '<script')).toBe(0)
  })

  /* the search as it was, a character at a time: what the native one must answer */
  const fold = (code: number) => (code >= 65 && code <= 90 ? code + 32 : code)
  const matchesAt = (text: string, needle: string, at: number) =>
    [...needle].every((char, i) => fold(text.charCodeAt(at + i)) === char.charCodeAt(0))
  function slowIndexOf(text: string, needle: string, from: number) {
    for (let at = Math.max(0, from); at + needle.length <= text.length; at++) if (matchesAt(text, needle, at)) return at
    return -1
  }
  function slowLastIndexOf(text: string, needle: string, from: number) {
    for (let at = Math.min(from, text.length - needle.length); at >= 0; at--) if (matchesAt(text, needle, at)) return at
    return -1
  }

  it('answers as the search a character at a time did, from every position', () => {
    const texts = [
      '',
      '<',
      '<scrip',
      '<script',
      '<<SCRIPT',
      'İ<ScRiPt>a</script><script>',
      '<tondo-use<TONDO-USE></tondo-use></Tondo-Use>',
      'text <style>p{}</STYLE> <tondo-user-chip>',
    ]
    for (const text of texts)
      for (const needle of ['<script', '</script', '<style', '<tondo-use', '</tondo-use', '<'])
        for (let from = -2; from <= text.length + 2; from++) {
          expect(indexOfAscii(text, needle, from), `${text} ${needle} ${from}`).toBe(slowIndexOf(text, needle, from))
          expect(lastIndexOfAscii(text, needle, from), `${text} ${needle} ${from}`).toBe(
            slowLastIndexOf(text, needle, from),
          )
        }
  })
})
