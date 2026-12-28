import { useEffect, useMemo, useRef, useState } from 'react'
import { useChecklist } from '@/hooks/use-checklist'
import { editorSession } from '@/lib/editorSession'
import { canEditOpenCanvas, useStore } from '@/lib/store'
import { useT } from '@/lib/i18n'
import { placePdfPages, type PdfSource } from '@/lib/frameClipboard'
import { MAX_PDF_PAGES, openPdf, type ImportedPdfPage } from '@/lib/pdfImport'
import { importSvgInBrowser } from '@/lib/svgImport'
import { posthog } from '@/lib/posthog'
import { cn } from '@/lib/utils'
import { AppIcon } from '../ui/brand-mark'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { ArrowLeftIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, UploadIcon } from '../ui/icons'
import { Input } from '../ui/input'
import { Modal, ModalTitle } from '../ui/modal'
import { Pressable } from '../ui/pressable'
import { SelectionBar, SelectionBarAction } from '../ui/selection-bar'
import { ImportStepHeader } from '../ImportSources'
import { PdfPreview, PdfThumbnail, type Pdf } from './PdfPreview'

interface Props {
  canvasId: string
  source?: PdfSource
  onBack: () => void
  onClose: () => void
  onDone: (ids: string[], failedCount: number) => void
}

export function PdfImport({ canvasId, source, onBack, onClose, onDone }: Props) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const [picked, setPicked] = useState(source)
  const [result, setResult] = useState<{ file: File; pdf?: Pdf }>()
  const [saving, setSaving] = useState(false)
  const file = picked?.file
  const match = result && result.file === file ? result : null
  const loading = file && !match
  useEffect(() => {
    if (!file) return
    let cancelled = false
    let pdf: Pdf | undefined
    async function read(file: File) {
      try {
        const bytes = await file.arrayBuffer()
        if (cancelled) return
        pdf = await openPdf(new Uint8Array(bytes), file.name.replace(/\.pdf$/i, '').trim() || 'PDF')
        if (cancelled) pdf.close()
        else setResult({ file, pdf })
      } catch {
        if (!cancelled) setResult({ file })
      }
    }
    void read(file)
    return () => {
      cancelled = true
      pdf?.close()
    }
  }, [file])

  function choose(file?: File) {
    if (file) setPicked({ file, via: 'picker' })
  }

  return (
    <Modal
      size={match?.pdf ? 'xl' : 'md'}
      className={cn(
        'ph-no-capture ph-mask rr-block',
        match?.pdf && 'sm:max-w-[min(900px,calc(100vw-32px))] max-sm:p-3.5',
      )}
      aria-describedby={undefined}
      onClose={() => !saving && onClose()}
      showClose={!saving}
    >
      <Input
        type="file"
        hidden
        tabIndex={-1}
        aria-hidden
        accept=".pdf,application/pdf"
        ref={input}
        onChange={(event) => {
          choose(event.target.files?.[0])
          event.target.value = ''
        }}
      />
      {match?.pdf && picked ? (
        <Review
          pdf={match.pdf}
          source={picked}
          canvasId={canvasId}
          saving={saving}
          setSaving={setSaving}
          onBack={() => {
            setPicked(undefined)
            setResult(undefined)
          }}
          onDone={onDone}
        />
      ) : (
        <>
          <ImportStepHeader
            icon={<AppIcon brand="pdf" size={40} />}
            title={t('tools.exportPdfSource')}
            lede={t('panels.pdfIntro')}
          />
          <div
            className="mt-5 flex min-h-40 flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-sub p-5 text-center text-body text-ink-soft"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              if (event.dataTransfer.files.length === 1) choose(event.dataTransfer.files[0])
            }}
          >
            {loading ? (
              <span role="status" className="max-w-full truncate">
                {t('panels.pdfOpening', { file: file.name })}
              </span>
            ) : (
              <>
                {match && (
                  <p role="alert" className="text-accent-ink">
                    {t('panels.pdfUnreadable')}
                  </p>
                )}
                <Button variant="primary" onClick={() => input.current?.click()}>
                  <UploadIcon />
                  {t('panels.pdfChoose')}
                </Button>
                <span>{t('panels.pdfDrop')}</span>
              </>
            )}
          </div>
          <Button className="mt-4" variant="bare" onClick={onBack}>
            <ArrowLeftIcon />
            {t('common.back')}
          </Button>
        </>
      )}
    </Modal>
  )
}

type PageResults = Map<number, ImportedPdfPage | null>

/* Read one page per turn. Prioritise the one the person is looking at.
   Only the open page and a bounded selection need full-sized HTML. */
function usePages(pdf: Pdf, active: number, selected: number[]) {
  const [pages, setPages] = useState<PageResults>(new Map())
  const next = [active, ...selected.slice(0, MAX_PDF_PAGES)].find((index) => !pages.has(index))
  useEffect(() => {
    if (next === undefined) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      const page = await pdf.readPage(next, importSvgInBrowser).catch(() => null)
      if (cancelled) return
      const wanted = new Set([active, ...selected.slice(0, MAX_PDF_PAGES)])
      setPages((current) => new Map([...current].filter(([index]) => wanted.has(index))).set(next, page))
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [pdf, next, active, selected])
  return {
    pages,
    retry(index: number) {
      setPages((current) => {
        const updated = new Map(current)
        updated.delete(index)
        return updated
      })
    },
  }
}

function Review({
  pdf,
  canvasId,
  source,
  saving,
  setSaving,
  onBack,
  onDone,
}: Omit<Props, 'onClose' | 'source'> & {
  pdf: Pdf
  source: PdfSource
  saving: boolean
  setSaving: (saving: boolean) => void
}) {
  const t = useT()
  const [active, setActive] = useState(0)
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const list = strip.current!
    const cursor = list.querySelector('[aria-current="true"]')?.parentElement
    if (!cursor) return
    // A window change can turn the page list into a horizontal strip.
    const reveal = () => cursor.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => observer.disconnect()
  }, [active])
  const [saved, setSaved] = useState(new Map<number, string>())
  const [progress, setProgress] = useState(0)
  const [failed, setFailed] = useState<number[]>([])
  const [destination] = useState(() => useStore.getState().activePageId)
  const canSave = useStore((s) => s.canvas?.id === canvasId && s.activePageId === destination && canEditOpenCanvas(s))
  const start = Math.floor(active / MAX_PDF_PAGES) * MAX_PDF_PAGES
  const visible = Array.from({ length: Math.min(MAX_PDF_PAGES, pdf.count - start) }, (_, i) => start + i)
  const available = visible.filter((i) => !saved.has(i)).map(String)
  const pick = useChecklist(available, {
    initial: () => (pdf.count <= MAX_PDF_PAGES ? available : ['0']),
    limit: MAX_PDF_PAGES,
  })
  const selected = useMemo(() => [...pick.selected].map(Number).sort((a, b) => a - b), [pick.selected])
  const { pages, retry } = usePages(pdf, active, selected)
  const ready = selected.filter((i) => pages.get(i))
  const broken = selected.filter((i) => pages.get(i) === null)
  const page = pages.get(active)
  const pending = ready.length + broken.length < selected.length
  const canAdd =
    canSave && ready.length > 0 && ready.length === selected.length && ready.length <= MAX_PDF_PAGES && !saving

  function finish(frames: Map<number, string>) {
    const ids = [...frames.values()]
    const focus = frames.get(active)
    if (focus) ids.sort((a, b) => Number(b === focus) - Number(a === focus))
    onDone(ids, 0)
    if (ids[0]) useStore.getState().requestFlyTo(ids[0], 'result')
  }

  async function add() {
    if (!canAdd) return
    const visit = editorSession()
    setProgress(0)
    setSaving(true)
    const landed = new Map(saved)
    const errors: number[] = []
    try {
      const results = await placePdfPages(
        canvasId,
        selected.map((i) => pages.get(i)!),
        source.at,
        setProgress,
      )
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') landed.set(selected[i]!, result.value.id)
        else errors.push(selected[i]!)
      })
    } catch {
      errors.push(...selected)
    } finally {
      setSaving(false)
    }
    if (visit.disposed || useStore.getState().canvas?.id !== canvasId) return
    if (landed.size > saved.size)
      posthog.capture('pdf_imported', { page_count: landed.size - saved.size, via: source.via })
    if (!errors.length && useStore.getState().activePageId === destination) return finish(landed)
    setSaved(landed)
    setFailed(errors)
    pick.set(errors.map(String))
    if (errors.length) setActive(errors[0]!)
  }

  function status(index: number, item: ImportedPdfPage | null | undefined) {
    if (saved.has(index)) return t('panels.pdfAdded')
    if (failed.includes(index)) return t('panels.pdfFailed')
    if (item === null) return t('panels.pdfUnavailable')
    if (!item) return pick.selected.has(String(index)) ? t('common.loading') : null
    if (item.artworkIncomplete) return t('panels.pdfIncomplete')
    if (item.fonts.fallback.length) return t('panels.pdfFallback')
    return item.texts ? t('panels.pdfText', { count: item.texts }) : t('panels.pdfNoText')
  }

  const pageName = (index: number) => t('panels.exportPageNumber', { number: index + 1 })
  return (
    <>
      <div className="flex items-center gap-3 pr-7">
        <AppIcon brand="pdf" size={40} />
        <div className="min-w-0">
          <ModalTitle className="truncate pr-0" title={source.file.name}>
            {source.file.name}
          </ModalTitle>
          <p className="mt-0.5 text-body text-ink-soft">{t('panels.pdfReview')}</p>
        </div>
      </div>
      <SelectionBar
        className="mt-4 flex-wrap gap-y-1"
        count={selected.length}
        total={pdf.count}
        limit={MAX_PDF_PAGES}
        capped={pick.capped}
        actions={
          <>
            {pdf.count > MAX_PDF_PAGES && (
              <>
                <Button
                  size="icon-sm"
                  variant="bare"
                  disabled={!start}
                  aria-label={t('actions.previousPage')}
                  onClick={() => setActive(start - MAX_PDF_PAGES)}
                >
                  <ChevronLeftIcon />
                </Button>
                <span className="self-center text-label tabular-nums">
                  {start + 1}–{start + visible.length}
                </span>
                <Button
                  size="icon-sm"
                  variant="bare"
                  disabled={start + visible.length >= pdf.count}
                  aria-label={t('actions.nextPage')}
                  onClick={() => setActive(start + MAX_PDF_PAGES)}
                >
                  <ChevronRightIcon />
                </Button>
              </>
            )}
            <SelectionBarAction disabled={saving} onClick={() => pick.add(available)}>
              {t(pdf.count > MAX_PDF_PAGES ? 'panels.pdfSelectShown' : 'canvas.selectAll')}
            </SelectionBarAction>
            <SelectionBarAction disabled={saving} onClick={() => pick.set([])}>
              {t('canvas.clear')}
            </SelectionBarAction>
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:h-[clamp(245px,calc(var(--app-height)-370px),560px)] sm:grid-cols-[198px_minmax(0,1fr)] max-sm:grid-rows-[auto_clamp(185px,calc(var(--app-height)-390px),440px)]">
        <div
          ref={strip}
          className="flex min-h-0 gap-1 overflow-auto sm:flex-col"
          role="group"
          aria-label={t('canvas.pagesToImport')}
        >
          {visible.map((index) => {
            const item = pages.get(index)
            const label = pageName(index)
            const issue =
              item === null || item?.artworkIncomplete || item?.fonts.fallback.length || failed.includes(index)
            return (
              <div
                key={index}
                className={cn(
                  'flex shrink-0 items-center rounded-control hover:bg-sub',
                  active === index && 'bg-brand/10 hover:bg-brand/10',
                )}
              >
                <label className="relative grid w-9 shrink-0 cursor-pointer place-items-center self-stretch">
                  {saved.has(index) ? (
                    <CheckIcon className="text-success-ink" aria-label={t('panels.pdfAdded')} />
                  ) : (
                    <Checkbox {...pick.checkbox(String(index))} disabled={saving} aria-label={label} />
                  )}
                </label>
                <Pressable
                  className="flex items-center gap-2 rounded-row py-2 pr-2 sm:min-w-0 sm:flex-1"
                  aria-current={active === index}
                  onClick={() => setActive(index)}
                >
                  <PdfThumbnail pdf={pdf} index={index} />
                  <span className="flex min-w-0 flex-col gap-1 text-label max-sm:max-w-28">
                    <span className="whitespace-nowrap font-medium">{label}</span>
                    <span className={cn('text-caption text-ink-soft', issue && 'text-warning-ink')}>
                      {status(index, item)}
                    </span>
                  </span>
                </Pressable>
              </div>
            )
          })}
        </div>
        {page ? (
          <PdfPreview key={active} pdf={pdf} index={active} page={page} />
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-3 rounded-card bg-canvas text-body"
            role="status"
          >
            {page === null ? (
              <>
                {t('panels.pdfUnavailable')}
                <Button onClick={() => retry(active)}>{t('common.retry')}</Button>
              </>
            ) : (
              t('common.loading')
            )}
          </div>
        )}
      </div>
      <div className="mt-3 min-h-11 text-body text-ink-soft" aria-live="polite">
        {page && (
          <>
            <p className="font-medium text-ink">
              {pageName(active)} · {page.texts ? t('panels.pdfText', { count: page.texts }) : t('panels.pdfNoText')} ·{' '}
              {t('panels.pdfArtwork', { count: page.layers })}
            </p>
            <p className="mt-1">{page.texts ? t('panels.pdfEdit') : t('panels.pdfFlat')}</p>
            {page.artworkIncomplete && <p className="text-warning-ink">{t('panels.pdfMissing')}</p>}
            {page.fonts.fallback.length > 0 && (
              <p className="break-words text-warning-ink">
                {t('panels.pdfFonts', { names: page.fonts.fallback.join(', ') })}
              </p>
            )}
          </>
        )}
        {!canSave ? (
          <p role="alert" className="text-accent-ink">
            {t('panels.pdfDestination')}
          </p>
        ) : (
          failed.length > 0 && (
            <p role="alert" className="text-accent-ink">
              {t('panels.pdfSaveError', { pages: failed.map((i) => i + 1).join(', ') })}
            </p>
          )
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
        {saved.size ? (
          <Button variant="ghost" disabled={saving || !canSave} onClick={() => finish(saved)}>
            {t('panels.pdfViewAdded')}
          </Button>
        ) : (
          <Button variant="bare" disabled={saving} onClick={onBack}>
            <ArrowLeftIcon />
            {t('common.back')}
          </Button>
        )}
        {broken.length ? (
          <Button
            onClick={() => {
              setActive(broken[0]!)
              retry(broken[0]!)
            }}
          >
            {t('panels.pdfRetry', { number: broken[0]! + 1 })}
          </Button>
        ) : (
          <Button variant="primary" aria-live="polite" disabled={!canAdd} onClick={add}>
            {saving
              ? t('panels.pdfSaving', { done: progress, count: selected.length })
              : pending && selected.length <= MAX_PDF_PAGES
                ? t('panels.pdfProgress', { done: ready.length, count: selected.length })
                : t('panels.pdfAdd', { count: selected.length })}
          </Button>
        )}
      </div>
    </>
  )
}
