import { useEffect, useMemo, useRef, useState } from 'react'
import { placeInHead } from '../../../shared/htmlSlots'
import { useT } from '@/lib/i18n'
import type { ImportedPdfPage, openPdf } from '@/lib/pdfImport'
import { Button } from '../ui/button'
import { Segmented, SegmentedItem } from '../ui/segmented'

export type Pdf = Awaited<ReturnType<typeof openPdf>>

/* Both views use the same scroll position, scale and page box. Only the
   original is a bitmap. The other view runs the actual converted markup
   without scripts or network access, before any asset has been uploaded. */
const previewPolicy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">`

function Source({ pdf, index, side }: { pdf: Pdf; index: number; side: number }) {
  const t = useT()
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let src: string | undefined
    const timer = window.setTimeout(() => {
      try {
        const png = pdf.preview(index, side)
        src = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }))
        setUrl(src)
      } catch {
        setUrl('')
      }
    }, 0)
    return () => {
      window.clearTimeout(timer)
      if (src) URL.revokeObjectURL(src)
    }
  }, [pdf, index, side])
  if (url === '') return <span className="text-label text-ink-soft">{t('panels.pdfPreviewFailed')}</span>
  return url && <img className="size-full" src={url} alt={t('panels.pdfOriginal')} />
}

export function PdfPreview({ pdf, index, page }: { pdf: Pdf; index: number; page: ImportedPdfPage }) {
  const t = useT()
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [actual, setActual] = useState(false)
  const [view, setView] = useState('result')
  const markup = useMemo(() => placeInHead(page.html, previewPolicy), [page])
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect)
    })
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])
  const fit = Math.min(1, size.width / page.width, size.height / page.height)
  const scale = actual ? 1 : fit
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 rounded-card bg-canvas p-3 max-sm:p-2">
      <div className="flex items-center justify-between gap-1">
        <Segmented
          className="whitespace-nowrap [&_button]:max-sm:flex-none [&_button]:max-sm:px-2"
          aria-label={t('panels.pdfCompare')}
          value={view}
          onValueChange={setView}
        >
          <SegmentedItem value="source">{t('panels.pdfOriginal')}</SegmentedItem>
          <SegmentedItem value="result">{t('panels.pdfResult')}</SegmentedItem>
        </Segmented>
        <span className="flex items-center gap-1.5 font-mono text-caption text-ink-soft">
          <span className="hidden sm:inline">
            {page.width}×{page.height}
          </span>
          <Button
            size="sm"
            variant="bare"
            className="phone:h-9"
            disabled={fit === 1}
            aria-label={t(actual ? 'actions.zoomFit' : 'actions.zoom100')}
            onClick={() => setActual(!actual)}
          >
            {Math.round(100 * scale)}%
          </Button>
        </span>
      </div>
      <div ref={area} className="min-h-0 flex-1">
        <div className="flex size-full overflow-auto">
          <div
            className="relative m-auto shrink-0 overflow-clip bg-white shadow-ring"
            style={{ width: page.width * scale, height: page.height * scale }}
          >
            <iframe
              sandbox=""
              tabIndex={-1}
              title={t('panels.pdfResult')}
              srcDoc={markup}
              className="pointer-events-none absolute origin-top-left border-0"
              style={{ width: page.width, height: page.height, transform: `scale(${scale})` }}
            />
            {view === 'source' && (
              <div className="absolute inset-0 grid place-items-center bg-white">
                <Source pdf={pdf} index={index} side={Math.min(2048, Math.max(page.width, page.height) * 2)} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Render source thumbnails only for rows that scroll into view. */
export function PdfThumbnail({ pdf, index }: { pdf: Pdf; index: number }) {
  const box = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setShown(true)
        observer.disconnect()
      }
    })
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  return (
    <span
      ref={box}
      aria-hidden
      className="grid h-14 w-11 shrink-0 place-items-center overflow-hidden max-sm:h-10 max-sm:w-8 [&_img]:object-contain"
    >
      {shown && <Source pdf={pdf} index={index} side={112} />}
    </span>
  )
}
