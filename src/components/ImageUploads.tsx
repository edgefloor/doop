import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ImagePage, ImageScope, PickerImage } from '../../shared/imagePicker'
import { stripTondoTickets } from '../../shared/tondoAssets'
import { ApiError, req } from '../lib/api'
import { editorSession } from '../lib/editorSession'
import { useLocale, useT, type Translate } from '../lib/i18n'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { ArrowLeftIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, ImageIcon, XIcon } from './ui/icons'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'
import { SearchField } from './ui/search-field'
import { Segmented, SegmentedItem } from './ui/segmented'

type Props = {
  canvasId: string
  src: string
  onPick: (resolve: () => Promise<string>) => Promise<void>
  onClose: (used: boolean) => void
}

const scopeHints = {
  canvas: 'inspector.canvasImagesHint',
  account: 'inspector.myImagesHint',
  workspace: 'inspector.workspaceImagesHint',
} as const

export function ImageUploads({ canvasId, src, onPick, onClose }: Props) {
  const t = useT()
  const workspace = useStore((s) => s.canvas?.workspaceId)
  const [scope, setScope] = useState<ImageScope>('canvas')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const query = search.trim()
  const base = `/api/canvases/${encodeURIComponent(canvasId)}/images`

  return (
    <Modal
      onEscapeKeyDown={(event) => {
        if (event.isComposing || busy) event.preventDefault()
      }}
      size="xl"
      className="group/uploads z-[80] flex h-[min(580px,calc(var(--app-height)-24px))] max-w-[min(840px,calc(100vw-24px))] flex-col overflow-hidden p-0 sm:max-h-[calc(var(--app-height)-24px)]"
      onClose={() => !busy && onClose(false)}
      showClose={!busy}
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        if (window.matchMedia('(pointer: fine)').matches) {
          event.preventDefault()
          input.current?.focus()
        }
      }}
    >
      <ModalTitle className="px-5 pt-4 pb-3">{t('inspector.chooseUpload')}</ModalTitle>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 max-sm:group-has-[[data-detail]]/uploads:invisible sm:gap-4 sm:px-5">
        <Segmented
          className="w-full sm:w-auto"
          value={scope}
          onValueChange={(value) => setScope(value as ImageScope)}
          disabled={busy}
          aria-label={t('inspector.uploadSource')}
        >
          <SegmentedItem value="canvas" className="px-1.5 sm:px-3">
            {t('inspector.canvasImages')}
          </SegmentedItem>
          <SegmentedItem value="account" className="px-1.5 sm:px-3">
            {t('inspector.myImages')}
          </SegmentedItem>
          {workspace && (
            <SegmentedItem value="workspace" className="px-1.5 sm:px-3">
              {t('rail.workspace')}
            </SegmentedItem>
          )}
        </Segmented>
        <SearchField
          ref={input}
          className="h-9 min-w-0 flex-1 basis-52 sm:h-8"
          aria-label={t('inspector.searchImages')}
          placeholder={t('inspector.searchImages')}
          value={search}
          disabled={busy}
          maxLength={160}
          onChange={(e) => setSearch(e.target.value)}
          trailing={
            search && (
              <IconButton
                size="sm"
                disabled={busy}
                aria-label={t('inspector.clearImageSearch')}
                onClick={() => {
                  setSearch('')
                  input.current?.focus()
                }}
              >
                <XIcon size="rail" />
              </IconButton>
            )
          }
        />
      </div>
      <p className="border-b border-line-soft px-4 pb-3 text-label text-ink-soft sm:px-5">{t(scopeHints[scope])}</p>
      {/* A scope or query change retires the whole selection, including any pending page. */}
      <Gallery
        key={JSON.stringify([base, scope, query])}
        base={base}
        scope={scope}
        query={query}
        canvasId={canvasId}
        src={stripTondoTickets(src)}
        busy={busy}
        setBusy={setBusy}
        onPick={onPick}
        onClose={onClose}
      />
    </Modal>
  )
}

type GalleryProps = Props & {
  base: string
  scope: ImageScope
  query: string
  busy: boolean
  setBusy: (busy: boolean) => void
}

function format(file: PickerImage) {
  return file.mime.split('/')[1]?.split('+')[0]?.toUpperCase()
}

function sourceName(file: PickerImage, t: Translate) {
  return file.source_canvas_name || t('inspector.myImages')
}

function useImages(base: string, scope: ImageScope, query: string) {
  const t = useT()
  const [page, setPage] = useState<ImagePage>({ files: [], next_offset: null })
  const [request, setRequest] = useState<{ offset: number; onPage?: () => void } | null>({ offset: 0 })
  const [failure, setFailure] = useState<string>()
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ scope, query, offset: String(request.offset) })
    const timer = window.setTimeout(
      async () => {
        try {
          const result = await req<ImagePage>(`${base}?${params}`, { signal })
          if (!signal.aborted) {
            setPage((old) => ({ ...result, files: [...old.files, ...result.files] }))
            if (result.files.length) request.onPage?.()
          }
        } catch (error) {
          if (!signal.aborted) {
            setFailure(
              t(
                error instanceof ApiError && error.status === 403 ? 'inspector.imagesDenied' : 'inspector.imagesFailed',
              ),
            )
          }
        } finally {
          if (!signal.aborted) setRequest(null)
        }
      },
      query && !request.offset ? 200 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [base, scope, query, request, t])

  function loadMore(onPage?: () => void) {
    setFailure(undefined)
    setRequest({ offset: page.next_offset ?? 0, onPage })
  }
  return { ...page, loading: !!request, failure, loadMore }
}

function Gallery({ base, query, ...settings }: GalleryProps) {
  const { scope, src, busy } = settings
  const t = useT()
  const { locale } = useLocale()
  const [index, setIndex] = useState(0)
  const [detail, setDetail] = useState(false)
  const [unavailable, setUnavailable] = useState<string[]>([])
  const grid = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const { files, next_offset, loading, failure, loadMore } = useImages(base, scope, query)
  const selected = files[index]
  const preview = (file: PickerImage) => `${base}/${encodeURIComponent(file.handle)}/preview?scope=${scope}`

  // When a batch has no descriptions, show its shared caption once, above the artwork.
  const captions = useMemo(() => {
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
    return files.map(
      (file) =>
        file.description?.trim() ||
        (scope === 'canvas' ? `${format(file)} · ${date.format(new Date(file.uploaded_at))}` : sourceName(file, t)),
    )
  }, [files, scope, locale, t])
  const grouped = files.length > 1 && captions.every((caption) => caption === captions[0])

  useLayoutEffect(() => {
    if (detail) back.current?.focus()
  }, [detail])

  useLayoutEffect(() => {
    const active = grid.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    if (grid.current?.contains(document.activeElement)) active?.focus({ preventScroll: true })
    if (!back.current?.offsetWidth) active?.scrollIntoView({ block: 'nearest' })
  }, [index])

  function nextPage() {
    if (next_offset === null || loading) return
    // A user can move back through the grid before this page arrives.
    loadMore(() => setIndex((old) => (old === files.length - 1 ? files.length : old)))
  }

  function navigate(event: KeyboardEvent, i: number) {
    if (!grid.current) return
    const columns = getComputedStyle(grid.current).gridTemplateColumns.split(' ').length
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key]
    if (!step) return
    event.preventDefault()
    const next = i + step
    if (next === files.length && step === 1) return nextPage()
    if (!files[next]) return
    setIndex(next)
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={cn('min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5', detail && 'max-sm:invisible')}
        aria-busy={loading}
      >
        {grouped && (
          <p className="mb-3 truncate text-label font-medium text-ink-soft" title={captions[0]}>
            {captions[0]}
          </p>
        )}
        <div ref={grid} className={cn('grid grid-cols-2 gap-3 xs:grid-cols-3', !grouped && 'gap-y-4')}>
          {files.map((file, i) => {
            const title = captions[i]!
            return (
              <Pressable
                key={file.handle}
                className="group min-w-0 scroll-my-4 rounded-control"
                focus="ring"
                disabled={busy}
                aria-pressed={i === index}
                aria-label={`${i + 1} · ${title}`}
                tabIndex={i === index ? 0 : -1}
                onKeyDown={(e) => navigate(e, i)}
                onClick={() => {
                  setIndex(i)
                  setDetail(true)
                }}
              >
                <span
                  className={cn(
                    'relative block aspect-[4/3] overflow-hidden rounded-control bg-sub ring-offset-2 ring-offset-surface',
                    i === index ? 'sm:ring-2 sm:ring-brand' : 'group-hover:ring-1 group-hover:ring-ink-faint',
                  )}
                >
                  {unavailable.includes(file.handle) ? (
                    <span className="grid size-full place-items-center text-ink-faint">
                      <ImageIcon />
                    </span>
                  ) : (
                    <Thumbnail url={preview(file)} />
                  )}
                  {file.url && file.url === src && (
                    <span
                      title={t('inspector.currentImage')}
                      className="absolute right-1.5 bottom-1.5 grid size-5 place-items-center rounded-full bg-surface shadow-ring"
                    >
                      <CheckIcon size="rail" />
                    </span>
                  )}
                </span>
                {!grouped && (
                  <span className="mt-1.5 block truncate text-label text-ink-soft" title={title}>
                    {title}
                  </span>
                )}
              </Pressable>
            )
          })}
        </div>
        <div
          className={cn(
            'flex flex-col items-center gap-2 text-center text-label text-ink-soft',
            files.length ? 'mt-4' : 'h-full justify-center',
          )}
        >
          {loading ? (
            <span role="status">{t('common.loading')}</span>
          ) : failure || next_offset !== null ? (
            <>
              {failure && <p role="alert">{failure}</p>}
              <Button size="sm" disabled={busy} onClick={() => loadMore()}>
                {failure ? t('common.retry') : t('inspector.moreImages')}
              </Button>
            </>
          ) : (
            !files.length && (
              <>
                <ImageIcon className="text-ink-faint" size={24} />
                <p className="text-copy font-medium text-ink">
                  {t(query ? 'inspector.noMatchingImages' : 'inspector.imagesEmpty')}
                </p>
                {query && <p className="max-w-72">{t('inspector.missingImageDescriptions')}</p>}
              </>
            )
          )}
        </div>
      </div>
      {selected && (
        <div
          data-detail={detail ? '' : undefined}
          className={cn(
            'flex w-2/5 flex-col gap-3 overflow-y-auto overscroll-contain border-l border-line-soft bg-surface p-5 max-sm:absolute max-sm:inset-0 max-sm:w-full max-sm:pt-3 max-sm:pb-4',
            !detail && 'max-sm:hidden',
          )}
        >
          <div className="flex items-center gap-1 max-sm:pr-5">
            <IconButton
              ref={back}
              className="sm:hidden"
              aria-label={t('common.back')}
              disabled={busy}
              onClick={() => {
                setDetail(false)
                requestAnimationFrame(() => grid.current?.querySelectorAll('button')[index]?.focus())
              }}
            >
              <ArrowLeftIcon />
            </IconButton>
            <span className="mr-auto min-w-0 truncate text-body font-medium" title={sourceName(selected, t)}>
              {sourceName(selected, t)}
            </span>
            <span className="shrink-0 text-caption text-ink-soft tabular-nums">
              {index + 1} / {files.length}
              {next_offset !== null && '+'}
            </span>
            <IconButton
              aria-label={t('inspector.previousImage')}
              disabled={busy || !index}
              onClick={() => setIndex(index - 1)}
            >
              <ChevronLeftIcon />
            </IconButton>
            <IconButton
              aria-label={t('inspector.nextImage')}
              disabled={busy || (index === files.length - 1 && (loading || next_offset === null))}
              onClick={() => (index === files.length - 1 ? nextPage() : setIndex(index + 1))}
            >
              <ChevronRightIcon />
            </IconButton>
          </div>
          <ImageDetail
            key={selected.handle}
            file={selected}
            unavailable={unavailable.includes(selected.handle)}
            onUnavailable={() => setUnavailable((old) => [...old, selected.handle])}
            preview={preview(selected)}
            useUrl={`${base}/${encodeURIComponent(selected.handle)}/use`}
            {...settings}
          />
        </div>
      )}
    </div>
  )
}

const checkerboard = {
  backgroundImage: 'conic-gradient(var(--paper-deep) 25%, var(--sub) 0 50%, var(--paper-deep) 0 75%, var(--sub) 0)',
  backgroundSize: '16px 16px',
}

function Thumbnail({ url, onLoad }: { url: string; onLoad?: () => void }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <span className="flex size-full flex-col items-center justify-center gap-2 text-center text-caption text-ink-soft">
        {t('inspector.noImagePreview')}
        {onLoad && (
          <Button size="sm" onClick={() => setFailed(false)}>
            {t('common.retry')}
          </Button>
        )}
      </span>
    )
  return (
    <img
      alt=""
      src={url}
      draggable={false}
      loading={onLoad ? 'eager' : 'lazy'}
      className="absolute inset-0 m-auto max-h-full max-w-full object-contain"
      style={checkerboard}
      onLoad={onLoad}
      onError={() => setFailed(true)}
    />
  )
}

function ImageDetail({
  file,
  unavailable,
  onUnavailable,
  preview,
  useUrl,
  scope,
  canvasId,
  src,
  busy,
  setBusy,
  onPick,
  onClose,
}: Omit<GalleryProps, 'query' | 'base'> & {
  file: PickerImage
  unavailable: boolean
  onUnavailable: () => void
  preview: string
  useUrl: string
}) {
  const t = useT()
  const { locale } = useLocale()
  const canvas = useStore((s) => s.canvas?.name)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const current = file.url && file.url === src
  const copy = file.source_canvas_id !== canvasId
  const date = new Date(file.uploaded_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const size = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: file.size >= 1e6 ? 'megabyte' : 'kilobyte',
    maximumFractionDigits: 1,
  }).format(file.size / (file.size >= 1e6 ? 1e6 : 1000))

  async function apply() {
    setBusy(true)
    setError(undefined)
    const session = editorSession()
    let copied = false
    try {
      await onPick(async () => {
        const { url } = await req<{ url: string }>(useUrl, { method: 'POST', body: JSON.stringify({ scope }) })
        copied = copy
        return url
      })
      onClose(true)
    } catch (err) {
      if (session.disposed) return
      if (copied) {
        useStore.getState().pushNotice(t('inspector.imageCopiedOnly'))
        onClose(false)
      } else if (err instanceof ApiError) {
        if (err.status === 413) setError(t('inspector.copyImageLimit'))
        else if ([401, 403, 404, 422].includes(err.status)) onUnavailable()
        else setError(t('inspector.imageReplaceFailed'))
      } else {
        setError(err instanceof Error && !(err instanceof TypeError) ? err.message : t('inspector.imageReplaceFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="relative min-h-28 flex-1 overflow-hidden rounded-control bg-sub">
        {unavailable ? (
          <span className="grid size-full place-items-center text-ink-faint">
            <ImageIcon size={28} />
          </span>
        ) : (
          <Thumbnail url={preview} onLoad={() => setReady(true)} />
        )}
      </div>
      <div className="space-y-2 text-label text-ink-soft" aria-live="polite">
        {file.description && (
          <p className="max-h-16 overflow-y-auto text-body wrap-anywhere text-ink">{file.description}</p>
        )}
        <p>
          {format(file)} · {size} · {date}
        </p>
        {copy && (
          <p className="max-h-24 overflow-y-auto wrap-anywhere">
            {t('inspector.copyImageNotice', { canvas: canvas || t('inspector.canvasImages') })}
          </p>
        )}
        {(unavailable || error) && (
          <p role="alert" className="text-accent-ink">
            {unavailable ? t('inspector.imageUnavailable') : error}
          </p>
        )}
      </div>
      <Button
        variant="primary"
        className="whitespace-normal"
        disabled={!ready || !!current || busy || unavailable}
        onClick={() => void apply()}
      >
        {busy
          ? t('common.loading')
          : current
            ? t('inspector.currentImage')
            : copy
              ? t('inspector.copyAndUse')
              : t('inspector.useImage')}
      </Button>
    </>
  )
}
