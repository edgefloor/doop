// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { withWebFontLinks } from '../shared/webFonts'
import { PDFDocument } from 'mupdf'
import { describe, expect, it, vi } from 'vitest'
import { importPdf, isPdfFile, MAX_PDF_PAGES, openPdf, storePictures } from '../src/lib/pdfImport'
import { importSvgMarkup } from '../src/lib/svgImport'

const report = new Uint8Array(readFileSync(path.join(import.meta.dirname, 'fixtures/pdf/report.pdf')))

function save(doc: PDFDocument, options = '') {
  try {
    const buffer = doc.saveToBuffer(options)
    try {
      return buffer.asUint8Array().slice()
    } finally {
      buffer.destroy()
    }
  } finally {
    doc.destroy()
  }
}

function deck(count: number, options = '') {
  const doc = new PDFDocument()
  const resources = { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } } }
  for (let i = 1; i <= count; i++) {
    const contents = `20 20 40 40 re f BT /F1 14 Tf 10 100 Td (Slide ${i}) Tj ET`
    doc.insertPage(-1, doc.addPage([0, 0, 300, 150], 0, resources, contents))
  }
  return save(doc, options)
}

describe('openPdf', () => {
  it('converts only requested pages, keeping source numbers even beyond the batch limit', async () => {
    const count = MAX_PDF_PAGES + 1
    const pdf = await openPdf(deck(count), 'Deck')
    const convert = vi.fn(importSvgMarkup)
    try {
      expect(pdf.count).toBe(count)
      const png = pdf.preview(count - 1, 200)
      expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
      const header = new DataView(png.buffer, png.byteOffset, png.byteLength)
      expect([header.getUint32(16), header.getUint32(20)]).toEqual([200, 100])
      expect(convert).not.toHaveBeenCalled()
      const last = await pdf.readPage(count - 1, convert)
      expect(last.name).toBe(`Deck · ${count}`)
      expect(last.html).toContain(`Slide ${count}`)
      // A 40 pt path on a 300 pt page, plus the SVG editor's handle padding.
      expect(last.html).toMatch(/width:1[34]\.\d+%/)
      expect(last).toMatchObject({ texts: 1, layers: 1, fonts: { embedded: [], fallback: ['Helvetica'] } })
      const first = await pdf.readPage(0, convert)
      expect(first.name).toBe('Deck · 1')
      expect(first.html).toContain('Slide 1')
      expect(convert).toHaveBeenCalledTimes(2)
    } finally {
      pdf.close()
    }
  })

  it('keeps pictures local and finishes an in-flight read when the review closes', async () => {
    const pdf = await openPdf(report, 'Report')
    const pending = pdf.readPage(0, importSvgMarkup)
    pdf.close()
    pdf.close()
    const page = await pending
    expect(page.html).toContain('data:image/')
    expect(page.artworkIncomplete).toBeFalsy()
    expect(page.fonts.embedded).toHaveLength(5)
    expect(page.fonts.fallback).toEqual([])
    await expect(pdf.readPage(0, importSvgMarkup)).rejects.toThrow(/closed/)
    expect(() => pdf.preview(0, 100)).toThrow(/closed/)
  })

  it('rejects invalid indexes and preview sizes without losing the session', async () => {
    const pdf = await openPdf(deck(1), 'Slide')
    try {
      for (const index of [-1, 0.25, 1, NaN]) {
        await expect(pdf.readPage(index, importSvgMarkup)).rejects.toThrow(RangeError)
        expect(() => pdf.preview(index, 100)).toThrow(RangeError)
      }
      expect(() => pdf.preview(0, 0)).toThrow(RangeError)
      expect((await pdf.readPage(0, importSvgMarkup)).name).toBe('Slide')
    } finally {
      pdf.close()
    }
  })

  it('explains unreadable and password-protected inputs', async () => {
    await expect(openPdf(new TextEncoder().encode('not a PDF'), 'Broken')).rejects.toThrow(/PDF/)
    const locked = deck(1, 'encrypt=aes-256,user-password=secret,owner-password=owner')
    await expect(openPdf(locked, 'Locked')).rejects.toThrow(/password-protected/)
  })

  it('reports omitted and truncated artwork while preserving live text', async () => {
    const pdf = await openPdf(report, 'Report')
    try {
      const omitted = await pdf.readPage(0, () => null)
      expect(omitted).toMatchObject({ artworkIncomplete: true, layers: 0, texts: 7 })
      expect(omitted.html).toContain('Quarterly report')
      const partial = await pdf.readPage(0, (svg, name, options) =>
        importSvgMarkup(svg, name, { ...options, maxLayers: 1 }),
      )
      expect(partial).toMatchObject({ artworkIncomplete: true, layers: 1, texts: 7 })
    } finally {
      pdf.close()
    }
  })
})

it('stores inline pictures and keeps their markup if a store fails', async () => {
  const html = '<img src="data:image/png;base64,QQ=="><image href="data:image/jpeg;base64,Qg=="/>'
  const result = await storePictures(html, async (bytes, mime) => {
    if (mime !== 'image/png') throw new Error('offline')
    return '/assets/' + bytes[0]
  })
  expect(result).toBe('<img src="/assets/65"><image href="data:image/jpeg;base64,Qg=="/>')
})

describe('importPdf', () => {
  it('recognises a PDF by type or by name', () => {
    expect(isPdfFile(new File([], 'deck.pdf', { type: 'application/pdf' }))).toBe(true)
    expect(isPdfFile(new File([], 'deck.PDF', { type: '' }))).toBe(true)
    expect(isPdfFile(new File([], 'deck.svg', { type: 'image/svg+xml' }))).toBe(false)
  })

  it('makes one frame per page at the page’s CSS size', async () => {
    const [page, ...rest] = await importPdf(report, 'Report', { importSvg: importSvgMarkup })
    expect(rest).toHaveLength(0)
    expect(page).toMatchObject({ name: 'Report', width: 600, height: 400 })
  })

  it('keeps text editable, in the fonts the PDF embeds', async () => {
    const [page] = await importPdf(report, 'Report', { importSvg: importSvgMarkup })
    const doc = new DOMParser().parseFromString(page!.html, 'text/html')
    const texts = [...doc.querySelectorAll('p[data-tondo-drawing="text"]')]
    const heading = texts.find((p) => p.textContent === 'Quarterly report')!
    expect(heading).toBeTruthy()
    expect(heading.getAttribute('style')).toContain("font-family:'pdf-Helvetica-Bold', 'Helvetica', sans-serif;")
    expect(heading.getAttribute('style')).toContain('color:rgb(1 119 211)')
    expect(heading.getAttribute('style')).toMatch(/font-size:28px/)
    expect(heading.getAttribute('style')).toMatch(/left:40px;top:3\d(\.\d+)?px/)
    /* a run per font: the bold figure and the italic word stand alone */
    expect(texts.map((p) => p.textContent)).toEqual(
      expect.arrayContaining(['24%', 'churn', 'fell to a record low. Lorem ipsum dolor sit amet.', 'Get started']),
    )
    const faces = doc.querySelector('style[data-tondo-pdf-fonts]')!.textContent!
    for (const family of [
      'pdf-Helvetica-Bold',
      'pdf-Georgia',
      'pdf-Georgia-Bold',
      'pdf-Georgia-Italic',
      'pdf-Helvetica',
    ])
      expect(faces).toContain(`@font-face{font-family:"${family}";src:url(data:font/ttf;base64,`)
  })

  it('turns the artwork into editable layers and leaves no SVG text behind', async () => {
    const [page] = await importPdf(report, 'Report', { importSvg: importSvgMarkup })
    const doc = new DOMParser().parseFromString(page!.html, 'text/html')
    expect(doc.querySelectorAll('[data-tondo-drawing="path"]').length).toBeGreaterThanOrEqual(3)
    expect(doc.querySelector('text')).toBeNull()
    expect(doc.body.hasAttribute('data-tondo-canvas-element')).toBe(false)
    expect(page!.layers).toBeGreaterThan(0)
    expect(page!.texts).toBe(7)
  })

  it('reads inherited font resources from the page tree', async () => {
    const doc = new PDFDocument(report)
    const page = doc.findPage(0)
    page.get('Parent').put('Resources', page.get('Resources'))
    page.delete('Resources')
    const [result] = await importPdf(save(doc), 'Report', { importSvg: importSvgMarkup })
    expect(result!.fonts.embedded).toHaveLength(5)
    expect(result!.fonts.fallback).toEqual([])
  })

  it('leaves invisible OCR hidden and counts only visible runs and real artwork', async () => {
    const doc = new PDFDocument()
    const resources = { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } } }
    const contents = 'BT /F1 14 Tf 10 120 Td 3 Tr (invisible) Tj 0 -18 Td 0 Tr (visible <img src=x>) Tj ET'
    doc.insertPage(-1, doc.addPage([0, 0, 300, 150], 0, resources, contents))
    const [page] = await importPdf(save(doc), 'Report', { importSvg: importSvgMarkup })
    expect(page).toMatchObject({ layers: 0, texts: 1 })
    expect(page!.artworkIncomplete).toBeFalsy()
    expect(page!.html).not.toContain('invisible')
    expect(page!.html).toContain('visible &lt;img src=x&gt;')
  })

  it('preserves characters beyond the basic multilingual plane in live text', async () => {
    const doc = new PDFDocument()
    const map = doc.addStream(
      'begincmap 1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <41> <D83DDE00> endbfchar endcmap',
      {},
    )
    const resources = { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', ToUnicode: map } } }
    doc.insertPage(-1, doc.addPage([0, 0, 300, 150], 0, resources, 'BT /F1 14 Tf 10 100 Td (ABC) Tj ET'))
    const [page] = await importPdf(save(doc), 'Report', { importSvg: importSvgMarkup })
    expect(page!.html).toContain('😀BC')
  })

  it('keeps hostile names out of the stylesheet, inline styles and SVG importer', async () => {
    const doc = new PDFDocument(report)
    const font = doc.findPage(0).get('Resources', 'Font', 'F4')
    const name = `Bad'";background:url(//evil)"></text><img src=x></style>`
    font.put('BaseFont', name)
    font.get('DescendantFonts', 0).put('BaseFont', name)
    font.get('DescendantFonts', 0, 'FontDescriptor').put('FontName', name)
    const convert = vi.fn(importSvgMarkup)
    const [page] = await importPdf(save(doc), '<script>file</script>', { importSvg: convert })
    expect(convert).not.toHaveBeenCalled()
    expect(page!.artworkIncomplete).toBe(true)
    expect(page!.html).not.toMatch(/<script|<img|url\(\/\/|background:url/)
    expect(page!.html).toContain('Quarterly report')
    expect(page!.fonts.embedded).toHaveLength(5)
  })

  it('still stores inline pictures when the batch caller supplies a store', async () => {
    const storeImage = vi.fn(async () => '/assets/report.png')
    const [page] = await importPdf(report, 'Report', { importSvg: importSvgMarkup, storeImage })
    expect(storeImage).toHaveBeenCalled()
    expect(page!.html).toContain('/assets/report.png')
  })

  it('does not request a hosted font just because the PDF names one', async () => {
    const doc = new PDFDocument(report)
    const font = doc.findPage(0).get('Resources', 'Font', 'F4')
    font.put('BaseFont', 'Inter-Bold')
    font.get('DescendantFonts', 0).put('BaseFont', 'Inter-Bold')
    font.get('DescendantFonts', 0, 'FontDescriptor').put('FontName', 'Inter-Bold')
    const [page] = await importPdf(save(doc), 'Report', { importSvg: importSvgMarkup })
    expect(page!.html).toContain('pdf-Inter-Bold')
    expect(withWebFontLinks(page!.html)).toBe(page!.html)
  })

  it('reports the omitted pages in a limited file batch', async () => {
    const onTruncated = vi.fn()
    const pages = await importPdf(deck(3), 'Deck', { importSvg: importSvgMarkup, maxPages: 1, onTruncated })
    expect(pages).toHaveLength(1)
    expect(onTruncated).toHaveBeenCalledWith(2)
  })

  it('stops at the page limit', async () => {
    expect(await importPdf(report, 'Report', { importSvg: importSvgMarkup, maxPages: 0 })).toEqual([])
  })
})
