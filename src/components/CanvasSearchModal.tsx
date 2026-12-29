import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { CanvasMeta, WorkspaceSummary } from '../../shared/types'
import { canvasWorkspacePath, indexCanvases, searchCanvases, type CanvasHit } from '../lib/canvasSearch'
import { useLocale, useT, type Translate } from '../lib/i18n'
import { isComposingEnter } from '../lib/keys'
import { timeAgo } from '../lib/time'
import { cn } from '@/lib/utils'
import { FramePreview, FrameThumb } from './FramePreview'
import { Button } from './ui/button'
import { TrashIcon } from './ui/icons'
import { Kbd } from './ui/kbd'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'
import { SearchField } from './ui/search-field'
import { TileCover } from './ui/tile'

/* Search the full list, but only mount another batch of thumbnails as the
   reader approaches it. The field keeps focus and owns all arrow navigation. */
const BATCH = 24
const NO_SPACES: WorkspaceSummary[] = []
type Selection = { id: string; keyboard: boolean }

function locationOf({ canvas, workspace }: CanvasHit, t: Translate) {
  if (canvas.workspaceId) return canvasWorkspacePath(canvas, workspace ?? t('rail.workspace'))
  return canvas.shared ? t('rail.sharedWithMe') : t('rail.personal')
}

export function CanvasSearchModal({
  canvases,
  hidden,
  onSearchTrash,
  workspaces = NO_SPACES,
  loading,
  error,
  onRetry,
  onOpen,
  onClose,
}: {
  canvases: CanvasMeta[]
  hidden?: CanvasMeta[]
  onSearchTrash?: (query: string) => void
  workspaces?: WorkspaceSummary[]
  loading?: boolean
  error?: 'canvases' | 'workspaces'
  onRetry?: () => void
  onOpen: (canvas: CanvasMeta) => void
  onClose: () => void
}) {
  const t = useT()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<Selection>()
  const [limit, setLimit] = useState(BATCH)
  const opener = useRef<HTMLElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const index = useMemo(() => indexCanvases(canvases, workspaces), [canvases, workspaces])
  const results = useMemo(() => searchCanvases(index, query), [index, query])
  // A separate route to recovery. Hidden canvases never become options, even for an exact URL.
  const hiddenIndex = useMemo(() => indexCanvases(hidden ?? [], workspaces), [hidden, workspaces])
  const hiddenCount = useMemo(
    () => (query.trim() ? searchCanvases(hiddenIndex, query).length : 0),
    [hiddenIndex, query],
  )
  const active = selection
    ? Math.max(
        0,
        results.findIndex((hit) => hit.canvas.id === selection.id),
      )
    : 0
  const current = results[active]
  const count = results.length
  const visible = Math.min(count, Math.max(limit, active + 1))

  function changeQuery(value: string) {
    setQuery(value)
    setSelection(undefined)
    setLimit(BATCH)
    if (listRef.current) listRef.current.scrollTop = 0
  }

  /* Keep the same canvas selected across a list refresh. Scroll after React has
     mounted the next batch, never in the key handler or on a pointer hover. */
  useLayoutEffect(() => {
    if (selection?.keyboard) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, listId, selection])

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!current || e.nativeEvent.isComposing || isComposingEnter(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      onOpen(current.canvas)
      return
    }
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }
    const step = steps[e.key]
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    e.preventDefault()
    const next = Math.max(0, Math.min(active + step, count - 1))
    if (next >= limit) setLimit(limit + BATCH)
    setSelection({ id: results[next]!.canvas.id, keyboard: true })
  }

  const trashAction = hiddenCount > 0 && onSearchTrash && (
    <Button
      size="sm"
      className="min-w-0 gap-1.5 pointer-coarse:min-h-9"
      onClick={() => {
        opener.current = null
        onClose()
        onSearchTrash(query)
      }}
    >
      <TrashIcon aria-hidden /> {t('home.viewInTrash')} · {hiddenCount}
    </Button>
  )
  const status = loading
    ? t('common.loading')
    : error === 'canvases'
      ? t('rail.loadFailed')
      : trashAction
        ? t('home.onlyInTrash')
        : index.length === 0
          ? t('rail.noCanvases')
          : t('rail.noMatch', { query: query.trim() })
  const retry = (
    <Button
      size="sm"
      onClick={() => {
        inputRef.current?.focus()
        onRetry?.()
      }}
    >
      {t('common.retry')}
    </Button>
  )

  return (
    <Modal
      size="xl"
      onClose={onClose}
      /* Anchor the field while a short list contracts beneath it. */
      className={cn(
        'flex flex-col overflow-hidden p-0 sm:p-0 [--search-height:min(520px,var(--app-height)*0.82)]',
        'top-[calc(var(--viewport-top,0px)+(var(--app-height)-var(--search-height))/2)] translate-y-0',
        'min-h-[min(260px,var(--search-height))] max-h-[var(--search-height)] sm:max-h-[var(--search-height)]',
        current && 'md:h-[var(--search-height)]',
      )}
      aria-label={t('rail.searchCanvases')}
      aria-describedby={undefined}
      onOpenAutoFocus={(e) => {
        e.preventDefault()
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
        inputRef.current?.focus({ preventScroll: true })
      }}
      onCloseAutoFocus={(e) => {
        if (!opener.current?.isConnected) return
        e.preventDefault()
        opener.current.focus({ preventScroll: true })
      }}
      onEscapeKeyDown={(e) => {
        if (e.isComposing) e.preventDefault()
      }}
    >
      <ModalTitle className="sr-only">{t('rail.searchCanvases')}</ModalTitle>
      <SearchField
        ref={inputRef}
        role="combobox"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="go"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={current ? `${listId}-${active}` : undefined}
        variant="bar"
        className="shrink-0 pr-12"
        value={query}
        onChange={(e) => changeQuery(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t('rail.searchHint')}
        aria-label={t('rail.searchCanvases')}
        inputClassName="desktop:text-copy"
      />
      {error === 'workspaces' && (
        <div className="flex items-center justify-center gap-3 border-b border-line-soft px-4 py-1 text-label text-ink-soft">
          <span role="alert">{t('rail.spacesFailed')}</span>
          {retry}
        </div>
      )}
      <div className="relative flex min-h-0 flex-auto">
        <div
          ref={listRef}
          className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-2"
          id={listId}
          role="listbox"
          aria-busy={loading}
          aria-label={t('rail.results')}
          onScroll={(e) => {
            const list = e.currentTarget
            if (visible < count && list.scrollHeight - list.scrollTop - list.clientHeight < 240)
              setLimit(visible + BATCH)
          }}
        >
          {results.slice(0, visible).map((hit, i) => (
            <SearchOption
              key={hit.canvas.id}
              id={`${listId}-${i}`}
              hit={hit}
              position={i + 1}
              count={count}
              selected={i === active}
              onSelect={setSelection}
              onOpen={onOpen}
            />
          ))}
        </div>
        {current ? (
          <SearchPreview hit={current} onOpen={onOpen} />
        ) : (
          <div className="absolute inset-0 m-auto flex h-fit max-h-full flex-col items-center gap-3 overflow-auto px-6 py-4 text-center text-copy wrap-anywhere text-ink-soft">
            <p role={error === 'canvases' ? 'alert' : 'status'}>{status}</p>
            {error === 'canvases' ? retry : trashAction}
          </div>
        )}
      </div>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t border-line-soft px-3 py-1 text-caption text-ink-soft sm:gap-3 sm:px-4">
        <span role="status" className="min-w-0 flex-1 truncate">
          {current && (
            <>
              {query.trim() ? t('rail.results') : t('rail.recentlyEdited')} · {count}
            </>
          )}
        </span>
        {current && trashAction}
        {query && (
          <Button
            size="sm"
            variant="bare"
            onClick={() => {
              changeQuery('')
              inputRef.current?.focus()
            }}
          >
            {t('rail.clearSearch')}
          </Button>
        )}
        {current && !hiddenCount && (
          <span aria-hidden className="hidden items-center gap-1 sm:flex pointer-coarse:sm:hidden">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span className="mr-3 ml-1">{t('rail.navigate')}</span>
            <Kbd>↩</Kbd>
            <span className="ml-1">{t('rail.openCanvas')}</span>
          </span>
        )}
      </div>
    </Modal>
  )
}

const SearchOption = memo(function SearchOption({
  id,
  hit,
  position,
  count,
  selected,
  onSelect,
  onOpen,
}: {
  id: string
  hit: CanvasHit
  position: number
  count: number
  selected: boolean
  onSelect: (selection: Selection) => void
  onOpen: (canvas: CanvasMeta) => void
}) {
  const t = useT()
  const { canvas, owner, duplicate } = hit
  return (
    <Pressable
      id={id}
      tabIndex={-1}
      role="option"
      aria-selected={selected}
      aria-posinset={position}
      aria-setsize={count}
      focus="none"
      onPointerMove={(e) => {
        if (!selected && e.pointerType === 'mouse' && (e.movementX || e.movementY))
          onSelect({ id: canvas.id, keyboard: false })
      }}
      onClick={() => onOpen(canvas)}
      className={cn(
        'flex items-center gap-3 rounded-control px-2.5 py-2',
        selected ? 'bg-paper-deep' : 'hover:bg-paper',
      )}
    >
      <FrameThumb frameId={canvas.previewFrameId} fit={canvas.fitPreview} empty={null} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span
            className="min-w-0 truncate text-body font-medium text-ink max-md:line-clamp-2 max-md:whitespace-normal max-md:wrap-anywhere"
            title={canvas.name}
          >
            {canvas.name}
          </span>
          {duplicate && <span className="shrink-0 font-mono text-micro text-ink-soft">#{canvas.id.slice(-5)}</span>}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-caption text-ink-soft">
          <span className="truncate">{locationOf(hit, t)}</span>
          <span aria-hidden>·</span>
          <span className="truncate">{canvas.shared && owner ? owner : timeAgo(canvas.updatedAt)}</span>
        </span>
      </span>
    </Pressable>
  )
})

function SearchPreview({ hit, onOpen }: { hit: CanvasHit; onOpen: (canvas: CanvasMeta) => void }) {
  const t = useT()
  const { locale } = useLocale()
  const { canvas, owner } = hit
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale])
  return (
    <div className="hidden w-[46%] overflow-y-auto border-l border-line-soft bg-sub p-5 md:block">
      <Pressable
        onClick={() => onOpen(canvas)}
        tabIndex={-1}
        aria-label={t('rail.openCanvas')}
        className="rounded-card shadow-ring"
      >
        <TileCover aspect="16/10" className="rounded-card">
          <FramePreview
            key={canvas.previewFrameId}
            frameId={canvas.previewFrameId}
            fit={canvas.fitPreview}
            empty={t('home.emptyCanvas')}
          />
        </TileCover>
      </Pressable>
      <h3 className="mt-4 line-clamp-3 text-lead font-medium wrap-anywhere" title={canvas.name}>
        {canvas.name}
      </h3>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-label wrap-anywhere">
        <dt className="text-ink-soft">{t('rail.location')}</dt>
        <dd>{locationOf(hit, t)}</dd>
        {owner && (
          <>
            <dt className="text-ink-soft">{t('rail.owner')}</dt>
            <dd>{owner}</dd>
          </>
        )}
        <dt className="text-ink-soft">{t('home.sortUpdated')}</dt>
        <dd>{date.format(canvas.updatedAt)}</dd>
      </dl>
    </div>
  )
}
