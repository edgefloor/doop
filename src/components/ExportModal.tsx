import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useStore as useDraftStore } from 'zustand'
import { useStore } from '../lib/store'
import { editorSession } from '../lib/editorSession'
import { useFrameSaves } from '../lib/frameSaves'
import { api } from '../lib/api'
import { PresentationActions } from './PresentationActions'
import { PrintColors, type InkWrite } from './PrintColors'
import type { Frame } from '../../shared/types'
import { navigate } from '../lib/navigate'
import { readingOrder } from '../../shared/frameOrder'
import { MAX_PDF_FRAMES } from '../../shared/pdfLimits'
import {
  downloadFrameExports,
  downloadFramesPdf,
  downloadFramesPrintPdf,
  type PrintPdfOptions,
} from '../lib/frameExport'
import { DEFAULT_BLEED_MM } from '../../shared/printSizes'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { useExportTargets } from '../integrations/optionalIntegrations'
import type { ExportChecklist, ExportTarget } from '../integrations'
import { ImportStepFooter, ImportStepHeader, SourcePicker } from './ImportSources'
import { Button } from './ui/button'
import { PdfPageMenu } from './PdfPageMenu'
import { FrameThumb } from './FramePreview'
import { Checkbox } from './ui/checkbox'
import { AppIcon } from './ui/brand-mark'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { SelectionBar, SelectionBarAction } from './ui/selection-bar'
import { useT, type Translate } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { trackExport } from '../lib/exportEvents'
import { posthog } from '../lib/posthog'
import { useChecklist } from '../hooks/use-checklist'

function checklistCopy(t: Translate, destination: string, count: number, target?: ExportTarget): ExportChecklist {
  if (target && 'checklist' in target) return target.checklist(count)
  switch (destination) {
    case 'pdf':
      return {
        icon: <AppIcon brand="pdf" size={40} />,
        title: t('panels.exportPdfTitle'),
        lede: t('panels.exportPdfLede'),
        note: t('panels.exportPdfHint'),
        action: count > 1 ? t('panels.exportDownloadPdfPages', { count }) : t('panels.exportDownloadPdf'),
      }
    case 'presentation':
      return {
        icon: <AppIcon brand="presentation" size={40} />,
        title: t('panels.presentationTitle'),
        lede: t('panels.presentationLede'),
        note: t('panels.presentationNote'),
        action: t('panels.shareCopyLink'),
      }
    case 'print':
      return {
        icon: <AppIcon brand="pdf" size={40} />,
        title: t('panels.exportPrintTitle'),
        lede: t('panels.exportPrintLede'),
        action: t('panels.exportPrintAction'),
      }
    default:
      throw new Error('Unknown export destination')
  }
}

/**
 * The top bar's Export, in two steps: a picker of destinations mirroring the
 * import modal's source cards, then the page's frames as a checklist (the
 * canvas selection pre-checked). PDF, print and presentations share their page order and
 * selection for this dialog only. Integrations keep their own layer order.
 */
export function ExportModal({
  frames: openingFrames,
  initialSelection,
  readOnly = true,
  onClose,
}: {
  /** every frame on the current page, in layer order */
  frames: Frame[]
  /** frame ids checked when the modal opens; empty starts PDFs with visible frames */
  initialSelection: string[]
  readOnly?: boolean
  onClose: () => void
}) {
  const targets = useExportTargets()
  const [destination, setDestination] = useState<string | null>(null)
  const target = targets.find((item) => item.id === destination)
  const [dialog, setDialog] = useState<{
    Dialog: React.ComponentType<{ frames: Frame[]; onClose(): void }>
    frames: Frame[]
  } | null>(null)
  const presenting = destination === 'presentation'
  const paged = presenting || destination === 'pdf' || destination === 'print'
  const [reviewed, setReviewed] = useState<Frame[] | null>(null)
  const frames = paged && reviewed ? reviewed : openingFrames
  const live = useStore((s) => (paged && s.canvas?.id === openingFrames[0]?.canvasId ? s.canvas?.frames : undefined))
  const current = useMemo(() => new Map((live ?? frames).map((frame) => [frame.id, frame])), [live, frames])
  const canvasOrder = useMemo(() => readingOrder(frames), [frames])
  const [pageOrder, setPageOrder] = useState<Frame[] | null>(null)
  const listed = paged ? (pageOrder ?? canvasOrder) : frames
  // Only an explicit pick can include a hidden frame, even in a shift-click range.
  const visible = listed.filter((frame) => !frame.hidden).map((frame) => frame.id)
  const all = frames.map((frame) => frame.id)
  const pages = useChecklist(visible, {
    initial: () => (initialSelection.length ? initialSelection : visible),
    limit: MAX_PDF_FRAMES,
  })
  const integration = useChecklist(all, { initial: () => (initialSelection.length ? initialSelection : all) })
  const { selected, capped, set: setSelected, checkbox } = paged ? pages : integration
  const chosen = listed.filter((frame) => selected.has(frame.id))
  const [openingId, setOpeningId] = useState<string>()
  // A deliberate opening follows its frame through moves and review. Once
  // removed, it must not silently take over again if rechecked.
  if (openingId && paged && !chosen.some((frame) => frame.id === openingId)) setOpeningId(undefined)
  const pageNumbers = new Map(chosen.map((frame, i) => [frame.id, i]))
  const hasHidden = paged && visible.length < frames.length
  const saving = useFrameSaves((s) => paged && chosen.some((frame) => !!s.pending[frame.id]))
  const unsaved = useDraftStore(
    editorSession().htmlDrafts,
    (drafts) => paged && chosen.some((frame) => drafts[frame.id]?.state === 'dirty'),
  )
  const streaming = useStore((s) => paged && chosen.some((frame) => !!s.streams[frame.id]))
  const busy = saving || streaming || unsaved
  function changed(frame: Frame) {
    const next = current.get(frame.id)
    return (
      !next || next.pageId !== frame.pageId || next.updatedAt !== frame.updatedAt || !!next.hidden !== !!frame.hidden
    )
  }
  const stale = paged && chosen.some(changed)

  // Keep the original set and manual sequence. A page hidden since review
  // needs an explicit new check. New work elsewhere never joins the file.
  function refreshPages() {
    const refresh = (list: Frame[]) =>
      list.flatMap((frame) => {
        const next = current.get(frame.id)
        return next && next.pageId === frame.pageId ? [next] : []
      })
    setSelected(
      chosen
        .filter((frame) => {
          const next = current.get(frame.id)
          return next && next.pageId === frame.pageId && (!next.hidden || frame.hidden)
        })
        .map((frame) => frame.id),
    )
    const next = refresh(frames)
    const order = refresh(listed)
    const natural = readingOrder(next)
    setReviewed(next)
    setPageOrder(order.every((frame, i) => frame.id === natural[i]?.id) ? null : order)
  }

  function movePage(frame: Frame, target: Frame) {
    // Move one row in the full list. Unchecking and rechecking keeps its place.
    const next = [...listed]
    next.splice(listed.indexOf(frame), 1)
    next.splice(listed.indexOf(target), 0, frame)
    setPageOrder(next.every((item, i) => item === canvasOrder[i]) ? null : next)
  }

  const colorSave = useRef<Promise<boolean>>(Promise.resolve(true))
  const failedColors = useRef(new Map<string, InkWrite>())
  const inkSession = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    inkSession.current = controller
    return () => controller.abort()
  }, [])
  const [colorSaveError, setColorSaveError] = useState(false)
  const [waitingForColors, setWaitingForColors] = useState(false)
  const [print, setPrint] = useState<PrintPdfOptions>({ bleedMm: DEFAULT_BLEED_MM, cropMarks: true, pdfx: 'x4' })
  /* the server refuses a longer PDF: keep the checklist open until it fits */
  const overPdfLimit = paged && chosen.length > MAX_PDF_FRAMES
  const t = useT()
  if (dialog) return <dialog.Dialog frames={dialog.frames} onClose={onClose} />

  function pick(id: string) {
    posthog.capture('frames_export_picked', { destination: id, frame_count: frames.length })
    const picked = targets.find((item) => item.id === id)
    if (picked && 'Dialog' in picked) {
      // Always use the opening selection, even after clearing another checklist.
      const selectedFrames = initialSelection.length
        ? frames.filter((frame) => initialSelection.includes(frame.id))
        : frames
      trackExport(id, selectedFrames.length, 'export_modal')
      setDialog({ Dialog: picked.Dialog, frames: selectedFrames })
    } else setDestination(id)
  }

  function queueSave(hex: string, write: InkWrite) {
    const session = inkSession.current?.signal
    colorSave.current = colorSave.current.then(async () => {
      if (!session || session.aborted) return false
      const saved = await write(AbortSignal.any([session, AbortSignal.timeout(10_000)]))
      if (session.aborted) return false
      if (saved) failedColors.current.delete(hex)
      else failedColors.current.set(hex, write)
      setColorSaveError(failedColors.current.size > 0)
      return saved
    })
    return colorSave.current
  }

  async function run() {
    if (!destination || !chosen.length || overPdfLimit || stale || busy) return
    if (destination === 'print' && !readOnly) {
      const session = inkSession.current?.signal
      // Some browsers keep focus in a number input when a button is clicked.
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
      setWaitingForColors(true)
      // Retry earlier failures, including rows no longer in the selection. A new
      // failure should return control to the user rather than start another wait.
      const retries = [...failedColors.current]
      await colorSave.current
      for (const [hex, write] of retries) {
        if (failedColors.current.get(hex) === write) await queueSave(hex, write)
      }
      if (session?.aborted) return
      setWaitingForColors(false)
      if (failedColors.current.size) return
    }
    trackExport(destination === 'print' ? 'print-pdf' : destination, chosen.length, 'export_modal')
    if (destination === 'pdf') void downloadFramesPdf(chosen[0]!.canvasId, chosen)
    else if (destination === 'print') void downloadFramesPrintPdf(chosen[0]!.canvasId, chosen, print)
    else if (target && 'format' in target) void downloadFrameExports(chosen, target.format)
    else if (target && 'send' in target) void target.send(chosen)
    onClose()
  }

  function openIntegrations() {
    onClose()
    navigate('/integrations')
  }

  if (!frames.length) {
    return (
      <Modal size="sm" onClose={onClose}>
        <ModalTitle>{t('panels.exportNothing')}</ModalTitle>
        <ModalLede>{t('panels.exportNothingLede')}</ModalLede>
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </ModalActions>
      </Modal>
    )
  }

  let body: ReactNode
  if (destination === null) {
    body = (
      <SourcePicker
        title={t('tools.exportTitle')}
        lede={t('tools.exportLede')}
        onPick={pick}
        sources={[
          ...targets.filter((item) => item.first),
          {
            id: 'pdf',
            title: t('tools.exportPdfSource'),
            blurb: t('tools.exportPdfSourceBlurb'),
            icon: <AppIcon brand="pdf" />,
          },
          {
            id: 'presentation',
            title: t('panels.presentationTitle'),
            blurb: t('panels.presentationBlurb'),
            icon: <AppIcon brand="presentation" />,
          },
          {
            id: 'print',
            title: t('panels.exportPrintSource'),
            blurb: t('panels.exportPrintSourceBlurb'),
            icon: <AppIcon brand="pdf" />,
          },
          ...targets.filter((item) => !item.first),
        ]}
      />
    )
  } else if (target?.connectStep) {
    body = target.connectStep(() => setDestination(null), openIntegrations)
  } else {
    const copy = checklistCopy(t, destination, chosen.length, target)
    const selectionError = overPdfLimit
      ? presenting
        ? t('panels.presentationLimit', { limit: MAX_PDF_FRAMES })
        : `${t('panels.exportPdfMax', { count: MAX_PDF_FRAMES })} ${t('panels.exportUncheck', { count: chosen.length - MAX_PDF_FRAMES })}`
      : presenting && chosen.some((frame) => frame.hidden)
        ? t('panels.presentationHidden')
        : null
    const checklist = (
      <>
        <SelectionBar
          className="mt-5 flex-wrap gap-y-1"
          count={chosen.length}
          total={frames.length}
          limit={paged ? MAX_PDF_FRAMES : undefined}
          capped={capped}
          actions={
            <span className="flex flex-wrap gap-x-3 gap-y-1 max-xs:gap-x-2">
              {paged && pageOrder && (
                <SelectionBarAction onClick={() => setPageOrder(null)}>
                  {t('panels.exportResetOrder')}
                </SelectionBarAction>
              )}
              {(!hasHidden || visible.length > 0) && (
                <SelectionBarAction onClick={() => setSelected(hasHidden ? visible : all)}>
                  {hasHidden ? t('panels.exportSelectVisible') : t('panels.exportSelectAll')}
                </SelectionBarAction>
              )}
              <SelectionBarAction onClick={() => setSelected([])}>{t('panels.exportClear')}</SelectionBarAction>
            </span>
          }
        />
        {selectionError && (
          <p role="alert" className="mb-2 px-0.5 text-caption text-accent-ink">
            {selectionError}
          </p>
        )}
        <div
          className={cn(
            'rounded-panel bg-surface shadow-ring',
            paged
              ? 'overflow-clip'
              : 'max-h-[calc(100dvh-390px)] overflow-y-auto sm:max-h-[min(350px,calc(100vh-390px))]',
          )}
          role="group"
          aria-label={t('panels.exportFramesAria')}
        >
          {listed.map((frame) => {
            const name = frame.name || t('panels.exportUntitled')
            const position = paged ? pageNumbers.get(frame.id) : undefined
            return (
              <div
                key={frame.id}
                className="flex items-center border-b border-line-soft transition-colors last:border-b-0 hover:bg-sub"
              >
                <label
                  className={cn(
                    'relative grid min-h-[60px] min-w-0 flex-1 cursor-pointer grid-cols-[20px_auto_minmax(0,1fr)] items-center gap-3 px-4 py-2.5 select-none',
                    paged && 'max-xs:gap-2 max-xs:px-2.5',
                  )}
                >
                  <Checkbox {...checkbox(frame.id)} />
                  <FrameThumb
                    frameId={frame.id}
                    revision={frame.updatedAt}
                    fit={paged}
                    className={paged ? 'grid-cols-1 grid-rows-1 max-xs:w-10' : undefined}
                  />
                  <span className="min-w-0">
                    <span
                      title={name}
                      className={cn(
                        'block text-copy font-medium text-ink',
                        paged ? 'line-clamp-2 wrap-anywhere' : 'truncate',
                      )}
                    >
                      {name}
                    </span>
                    <span className="flex flex-wrap gap-x-2 text-caption text-ink-faint">
                      <span className="font-mono">
                        {Math.round(frame.width)} × {Math.round(frame.height)}
                      </span>
                      {paged && changed(frame) && <span className="text-warning-ink">{t('panels.exportChanged')}</span>}
                      {paged && frame.hidden && <span className="text-ink-soft">{t('panels.exportHidden')}</span>}
                    </span>
                  </span>
                </label>
                {position !== undefined && (
                  <div className="mr-1.5 shrink-0 sm:mr-2.5">
                    <PdfPageMenu presentation={presenting} pages={chosen} index={position} onMove={movePage} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {destination === 'print' && (
          <>
            <PrintOptionsRow value={print} onChange={setPrint} />
            {chosen[0] && (
              <PrintColors
                key={canvasOrder
                  .filter((frame) => selected.has(frame.id))
                  .map((frame) => frame.updatedAt)
                  .join(',')}
                queueSave={readOnly ? undefined : queueSave}
                canvasId={chosen[0].canvasId}
                frameIds={canvasOrder.filter((frame) => selected.has(frame.id)).map((frame) => frame.id)}
              />
            )}
          </>
        )}
        {!selectionError && copy.note && <p className="mt-2 px-0.5 text-caption text-ink-soft">{copy.note}</p>}
      </>
    )
    body = (
      <>
        <ImportStepHeader icon={copy.icon} title={copy.title} lede={copy.lede} />
        {paged ? (
          <div className="print-export-scroll -mx-2 min-h-0 overflow-y-auto overscroll-contain px-2 pb-1">
            <fieldset className="min-w-0" disabled={waitingForColors}>
              {checklist}
            </fieldset>
            {destination === 'print' && !readOnly && colorSaveError && (
              <p role="alert" className="mt-2 text-caption text-accent-ink">
                {t('panels.exportPrintColorsFailed')}
              </p>
            )}
          </div>
        ) : (
          checklist
        )}
        {stale || busy ? (
          <div className="mt-3 border-t border-line-soft pt-3">
            <p role="alert" className="text-label text-warning-ink">
              {saving || streaming
                ? t(presenting ? 'panels.presentationWaiting' : 'panels.exportWaiting')
                : unsaved
                  ? t('panels.exportUnsaved')
                  : t('panels.exportReview')}
            </p>
            <div className="mt-2 flex justify-end gap-2">
              <Button variant="ghost" disabled={waitingForColors} onClick={() => setDestination(null)}>
                {t('common.back')}
              </Button>
              {stale && (
                <Button
                  variant="primary"
                  className="min-w-0 shrink whitespace-normal"
                  disabled={waitingForColors || busy}
                  onClick={refreshPages}
                >
                  {t(presenting ? 'panels.presentationRefresh' : 'panels.exportRefresh')}
                </Button>
              )}
            </div>
          </div>
        ) : presenting ? (
          <PresentationActions
            frames={selectionError ? [] : chosen}
            openingId={openingId}
            onOpenAt={setOpeningId}
            onBack={() => setDestination(null)}
          />
        ) : (
          <ImportStepFooter backDisabled={waitingForColors} onBack={() => setDestination(null)}>
            <Button
              variant="primary"
              className={paged ? 'min-w-0 shrink whitespace-normal max-xs:px-2' : undefined}
              disabled={!chosen.length || overPdfLimit || waitingForColors}
              onClick={() => void run()}
            >
              {copy.action}
            </Button>
          </ImportStepFooter>
        )}
      </>
    )
  }

  return (
    <Modal
      size="lg"
      className={cn(
        paged &&
          'grid grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden max-xs:px-3.5 sm:max-h-[calc(var(--app-height)-48px)]',
        destination === 'print' && 'sm:max-w-[704px] sm:px-[26px]',
        (presenting || destination === 'pdf') && 'sm:max-h-[min(720px,calc(var(--app-height)-48px))]',
      )}
      onClose={() => {
        inkSession.current?.abort()
        onClose()
      }}
    >
      {body}
    </Modal>
  )
}

const BLEEDS = [0, 2, 3, 5] as const

/** The print PDF's bleed, crop marks and PDF/X version, under its checklist. */
function PrintOptionsRow({ value, onChange }: { value: PrintPdfOptions; onChange: (next: PrintPdfOptions) => void }) {
  const t = useT()
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let alive = true
    api.printProfiles().then(
      (out) => alive && setProfiles(out.profiles),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [])
  const profile = value.profile ?? profiles[0]?.id
  return (
    <section className="mt-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-3 text-caption text-ink-soft">
      <h3 className="col-span-full text-lead font-medium text-ink">{t('panels.exportPrintSettings')}</h3>
      {profiles.length > 0 && profile && (
        <span className="col-span-full grid min-w-0 gap-1.5">
          {t('panels.exportPrintProfile')}
          <Select value={profile} onValueChange={(next) => onChange({ ...value, profile: next })}>
            <SelectTrigger
              size="sm"
              className="h-auto min-h-8 w-full bg-sub py-1.5 *:data-[slot=select-value]:whitespace-normal"
              aria-label={t('panels.exportPrintProfile')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </span>
      )}
      <span className="grid min-w-0 gap-1.5">
        {t('panels.exportPrintPdfx')}
        <Select
          value={value.pdfx}
          onValueChange={(next) => onChange({ ...value, pdfx: next === 'x1a' ? 'x1a' : 'x4' })}
        >
          <SelectTrigger size="sm" className="w-full bg-sub" aria-label={t('panels.exportPrintPdfx')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="x4">{t('panels.exportPrintX4')}</SelectItem>
            <SelectItem value="x1a">{t('panels.exportPrintX1a')}</SelectItem>
          </SelectContent>
        </Select>
      </span>
      <label className="flex h-8 cursor-pointer items-center gap-2">
        <Checkbox checked={value.cropMarks} onChange={() => onChange({ ...value, cropMarks: !value.cropMarks })} />
        {t('panels.exportPrintMarks')}
      </label>
      <span className="col-span-full grid min-w-0 gap-1.5">
        {t('panels.exportPrintBleed')}
        <Select value={String(value.bleedMm)} onValueChange={(next) => onChange({ ...value, bleedMm: Number(next) })}>
          <SelectTrigger size="sm" className="w-full bg-sub" aria-label={t('panels.exportPrintBleed')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BLEEDS.map((mm) => (
              <SelectItem key={mm} value={String(mm)}>
                {mm === 0 ? t('panels.exportPrintBleedNone') : `${mm} mm`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </span>
    </section>
  )
}
