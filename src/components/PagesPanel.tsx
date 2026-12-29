import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { nanoid } from 'nanoid'
import { canvasPages } from '../../shared/pages'
import type { CanvasPageInfo } from '../../shared/types'
import { canEditSelection, useStore } from '../lib/store'
import { canMoveFromPage, savePages, duplicatePage, moveFramesToPage } from '../lib/pageEdits'
import { beginMutation } from '../lib/editorMutation'
import { copyPageLink } from '../lib/pageUrl'
import { actionById } from '../lib/actions/registry'
import { chordHint, firstChord } from '../lib/actions/chords'
import { ApiError } from '../lib/api'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Pressable } from './ui/pressable'
import { PageIcon, PlusIcon, SearchIcon } from './ui/icons'
import { Tooltip } from './ui/tooltip'
import { cn } from '../lib/utils'
import {
  clampPagesPx,
  pagesHeightCss,
  pagesMaxPx,
  pagesMinPx,
  pagesPctOf,
  pagesPxAfterKey,
  usePagesPct,
} from '../lib/pagesSplit'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from './ui/context-menu'
import { MenuButton } from './ui/menu-button'
import { PagePicker } from './PagePicker'
import { useT } from '@/lib/i18n'

/** The small grey sub-heading over a section of the Layers panel, shared with
 *  its "Layers" row: the two must read as one family (a browser test checks
 *  their typography). */
export const sectionHeading = 'text-caption font-normal text-ink-faint'
const sectionBtn = 'size-5 phone:size-9 rounded-tag text-ink-faint hover:bg-paper-deep hover:text-ink'

/** `onFind` opens Find in the page list's and layer tree's place (`FindPanel`). */
export function PagesPanel({ canvasId, onFind }: { canvasId: string; onFind: () => void }) {
  const [pagesPct, setPagesPct] = usePagesPct(canvasId)
  /* the pages and whether the selection has a frame to move, not the frames:
     a drag does not draw the list again */
  const loaded = useStore((s) => s.canvas?.id === canvasId)
  const storedPages = useStore((s) => s.canvas?.pages)
  const activePageId = useStore((s) => s.activePageId)
  const selectedIds = useStore((s) => s.selectedIds)
  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const moveCount = useStore((s) => {
    if (!selected.size || !s.canvas) return 0
    let count = 0
    for (const frame of s.canvas.frames) {
      if (selected.has(frame.id) && canMoveFromPage(s.canvas, frame, s.activePageId, s)) count++
      if (count === selected.size) break
    }
    return count
  })
  const readOnly = !useStore(canEditSelection)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [name, setName] = useState('')
  /* set once Enter, Esc or a blur has settled the rename, so the blur that
     follows (the field unmounting, or being disabled while it saves) does
     not settle it a second time */
  const renameSettled = useRef(false)
  const renameInput = useRef<HTMLInputElement>(null)
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const [drag, setDrag] = useState<{ id: string; targetId: string | null; after: boolean } | null>(null)
  const didDrag = useRef(false)
  const stopDrag = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => stopDrag.current?.(), [readOnly])
  if (readOnly && renaming !== null) setRenaming(null)
  const t = useT()
  const pages = canvasPages({ id: canvasId, pages: storedPages })
  /* the picker is there to move the selection somewhere else, so it needs a second page */
  const showMovePicker = !readOnly && selectedIds.length > 0 && pages.length > 1
  const moveLabel = moveCount ? t('panels.pagesMoveFrames', { count: moveCount }) : t('stage.moveToPage')
  const activeRow = useRef<HTMLDivElement>(null)
  const position = pages.findIndex((page) => page.id === activePageId)
  // Deep links, Find, undo and collaborators can all change which row belongs in view.
  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' })
  }, [loaded, activePageId, position, showMovePicker])
  if (!loaded) return null
  const minPx = pagesMinPx(showMovePicker)
  const findHint = firstChord(actionById('find').keys)

  async function moveSelection(pageId: string) {
    const state = useStore.getState()
    const { canvas } = state
    if (canvas?.id !== canvasId || busy || !canEditSelection(state) || state.selectedIds !== selectedIds) return
    if (state.activePageId !== activePageId) return
    const movableIds = canvas.frames
      .filter((f) => selected.has(f.id) && canMoveFromPage(canvas, f, activePageId))
      .map((f) => f.id)
    if (!movableIds.length) return
    const { current: isCurrent } = beginMutation(canvasId)
    setBusy(true)
    try {
      await moveFramesToPage(canvas, movableIds, pageId)
    } catch {
      if (isCurrent()) useStore.getState().pushNotice(t('panels.pagesMoveFailed'))
    } finally {
      setBusy(false)
    }
  }

  /** Page-list edits run one after another, each built from the pages as the
   *  previous one left them: a rename committed by the press that starts a
   *  drag must not race the reorder that drag drops. Resolves to whether the
   *  edit saved. */
  function save(edit: (pages: CanvasPageInfo[]) => CanvasPageInfo[] | null, selectId?: string) {
    if (!canEditSelection(useStore.getState())) return false
    const { current: isCurrent } = beginMutation(canvasId)
    const task = saveQueue.current.then(async () => {
      const current = useStore.getState().canvas
      if (!current || !isCurrent()) return false
      const next = edit(canvasPages(current))
      if (!next) return false
      setBusy(true)
      try {
        await savePages(current, next, selectId)
        return isCurrent()
      } catch (error) {
        if (isCurrent()) {
          useStore
            .getState()
            .pushNotice(
              error instanceof ApiError && typeof error.body.error === 'string'
                ? error.body.error
                : t('panels.pagesSaveFailed'),
            )
        }
        return false
      } finally {
        setBusy(false)
      }
    })
    saveQueue.current = task.then(() => undefined)
    return task
  }

  function startRename(page: CanvasPageInfo) {
    renameSettled.current = false
    setRenaming(page.id)
    setName(page.name)
  }

  /** Enter or a click elsewhere keeps the typed name, as in Figma; an empty or
   *  unchanged one just closes the field. A failed save leaves it open. */
  async function commitRename(page: CanvasPageInfo) {
    if (renameSettled.current) return
    renameSettled.current = true
    const next = name.trim()
    if (!next || next === page.name) return setRenaming(null)
    const saved = await save((current) => current.map((p) => (p.id === page.id ? { ...p, name: next } : p)))
    if (saved) setRenaming(null)
    else renameSettled.current = false
  }

  function startDrag(e: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (busy || e.button !== 0 || e.detail > 1) return
    stopDrag.current?.()
    const startY = e.clientY
    const startX = e.clientX
    const pointerId = e.pointerId
    const controller = new AbortController()
    let moving = false
    let drop: { targetId: string; after: boolean } | null = null
    const cleanup = () => {
      controller.abort()
      stopDrag.current = null
      setDrag(null)
    }
    stopDrag.current = cleanup
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      if (!moving && Math.abs(event.clientY - startY) + Math.abs(event.clientX - startX) < 4) return
      moving = true
      didDrag.current = true
      event.preventDefault()
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-page-id]')
      const targetId = row?.dataset.pageId
      if (targetId && row && targetId !== id) {
        const box = row.getBoundingClientRect()
        drop = { targetId, after: event.clientY >= box.y + box.height / 2 }
      } else drop = null
      setDrag({ id, targetId: drop?.targetId ?? null, after: drop?.after ?? false })
    }
    window.addEventListener('pointermove', move, { signal: controller.signal, passive: false })
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerId !== pointerId) return
        cleanup()
        if (!moving || !drop) return
        const { targetId, after } = drop
        void save((current) => {
          const page = current.find((p) => p.id === id)
          const next = current.filter((p) => p.id !== id)
          const target = next.findIndex((p) => p.id === targetId)
          if (!page || target < 0) return null
          next.splice(target + (after ? 1 : 0), 0, page)
          return next
        })
      },
      { signal: controller.signal },
    )
    window.addEventListener('pointercancel', cleanup, { signal: controller.signal })
  }

  function duplicate(pageId: string) {
    if (!canEditSelection(useStore.getState())) return
    const { current: isCurrent } = beginMutation(canvasId)
    const task = saveQueue.current.then(async () => {
      const current = useStore.getState().canvas
      if (!current || !isCurrent()) return
      setBusy(true)
      try {
        await duplicatePage(current, pageId)
      } catch (error) {
        if (!isCurrent()) return
        useStore
          .getState()
          .pushNotice(
            error instanceof ApiError && typeof error.body.error === 'string'
              ? error.body.error
              : t('panels.pagesDuplicateFailed'),
          )
      } finally {
        setBusy(false)
      }
    })
    saveQueue.current = task
    return task
  }

  const addPage = (
    <Button
      variant="bare"
      size="icon-sm"
      className={sectionBtn}
      aria-label={t('panels.pagesAdd')}
      disabled={busy}
      onClick={() => {
        const id = nanoid(10)
        void save((current) => [...current, { id, name: `Page ${current.length + 1}` }], id)
      }}
    >
      <PlusIcon className="size-3.5" />
    </Button>
  )

  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const { name } of pages) {
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  const list = (
    <>
      {pages.map((page, index) => (
        <ContextMenu key={page.id}>
          <ContextMenuTrigger asChild>
            <div
              ref={page.id === activePageId ? activeRow : undefined}
              data-page-id={page.id}
              className={cn(
                'group relative flex h-[27px] scroll-my-1 items-center gap-1 rounded-row pr-2.5 text-label text-ink-soft hover:bg-sub',
                page.id === activePageId && 'bg-paper-deep text-ink hover:bg-paper-deep',
                drag?.id === page.id && 'opacity-40',
              )}
            >
              {drag?.targetId === page.id && (
                <div
                  className={`pointer-events-none absolute inset-x-0 h-0.5 bg-brand ${drag.after ? 'bottom-0' : 'top-0'}`}
                />
              )}
              <span
                className={cn(
                  'grid size-4 flex-none place-items-center pl-2.5 pr-0 box-content text-ink-faint',
                  page.id === activePageId && 'text-ink',
                )}
              >
                <PageIcon className="size-3.5" />
              </span>
              {renaming === page.id ? (
                <form
                  className="min-w-0 flex-1"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void commitRename(page)
                  }}
                >
                  <Input
                    ref={renameInput}
                    variant="bare"
                    inputSize="auto"
                    autoFocus
                    aria-label={t('panels.pagesName')}
                    maxLength={100}
                    disabled={busy}
                    onFocus={(e) => e.target.select()}
                    className="rounded-row bg-surface px-2 py-1 text-label shadow-elevation-1-focus desktop:text-label"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => void commitRename(page)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape') return
                      renameSettled.current = true
                      setRenaming(null)
                    }}
                  />
                </form>
              ) : (
                <Pressable
                  className={cn(
                    'min-w-0 flex-1 touch-none select-none truncate py-1.5 pl-0.5 text-label',
                    !readOnly && (drag ? 'cursor-grabbing' : 'cursor-grab'),
                    page.id === activePageId && 'font-medium',
                  )}
                  title={page.name}
                  aria-current={page.id === activePageId ? 'page' : undefined}
                  onPointerDown={(e) => {
                    didDrag.current = false
                    if (!readOnly) startDrag(e, page.id)
                  }}
                  onClick={(e) => {
                    if (didDrag.current) {
                      e.preventDefault()
                      return
                    }
                    useStore.getState().setActivePage(page.id)
                  }}
                  onDoubleClick={() => {
                    if (busy || readOnly || didDrag.current) return
                    startRename(page)
                  }}
                >
                  {repeated.has(page.name) ? (
                    <span className="flex items-center gap-2">
                      <bdi className="min-w-0 flex-1 truncate">{page.name}</bdi>
                      <span className="text-caption font-normal text-ink-soft tabular-nums">{index + 1}</span>
                    </span>
                  ) : (
                    page.name
                  )}
                </Pressable>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            onCloseAutoFocus={(e) => {
              if (renaming !== page.id) return
              /* the menu held focus when the field mounted, so autoFocus missed it */
              e.preventDefault()
              renameInput.current?.focus()
            }}
          >
            {!readOnly && (
              <>
                <ContextMenuItem disabled={busy} onSelect={() => startRename(page)}>
                  {t('panels.pagesRename')}
                </ContextMenuItem>
                <ContextMenuItem disabled={busy || pages.length >= 100} onSelect={() => void duplicate(page.id)}>
                  {t('panels.pagesDuplicate')}
                </ContextMenuItem>
              </>
            )}
            {/* the one entry a viewer has too: a link changes nothing */}
            <ContextMenuItem onSelect={() => void copyPageLink(canvasId, page.id)}>
              {t('panels.pagesCopyLink')}
            </ContextMenuItem>
            {!readOnly && (
              <ContextMenuItem
                tone="danger"
                disabled={busy || pages.length === 1}
                onSelect={() =>
                  void save((current) => (current.length > 1 ? current.filter((p) => p.id !== page.id) : null))
                }
              >
                {t('panels.pagesDelete')}
              </ContextMenuItem>
            )}
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </>
  )

  return (
    <div
      data-slot="pages-panel"
      className="relative flex flex-none flex-col border-b border-line-soft"
      style={
        pagesPct === null ? { maxHeight: pagesHeightCss(100, minPx) } : { height: pagesHeightCss(pagesPct, minPx) }
      }
    >
      <div
        className={cn('mt-1.5 flex h-6 phone:h-9 flex-none items-center justify-between pr-2.5 pl-3.5', sectionHeading)}
      >
        {pages.length > 1 ? (
          <PagePicker
            pages={pages}
            current={activePageId}
            label={t('panels.pagesSwitch')}
            onPick={(id) => {
              if (id === activePageId) activeRow.current?.scrollIntoView({ block: 'nearest' })
              else useStore.getState().setActivePage(id)
            }}
          >
            <MenuButton variant="quiet" className="-ml-1.5 h-full gap-1" aria-label={t('panels.pagesSwitch')}>
              <span data-slot="page-section-heading" className={sectionHeading}>
                {t('panels.pagesTitle')}
              </span>
              <span className="text-caption text-ink-faint tabular-nums">
                {position + 1}/{pages.length}
              </span>
            </MenuButton>
          </PagePicker>
        ) : (
          <span data-slot="page-section-heading" className={sectionHeading}>
            {t('panels.pagesTitle')}
          </span>
        )}
        <span className="flex gap-1">
          <Tooltip
            label={findHint ? `${t('actions.findLabel')} ${chordHint(findHint)}` : t('actions.findLabel')}
            side="bottom"
          >
            <Button
              variant="bare"
              size="icon-sm"
              className={sectionBtn}
              aria-label={t('actions.findLabel')}
              onClick={onFind}
            >
              <SearchIcon className="size-3.5" />
            </Button>
          </Tooltip>
          {!readOnly && addPage}
        </span>
      </div>
      <div className={cn('min-h-0 overflow-y-auto px-2 pb-1', pagesPct === null && 'max-h-[30vh]')}>{list}</div>
      {showMovePicker && (
        <div className="flex-none px-2 pb-2">
          <PagePicker
            pages={pages}
            current={activePageId}
            label={t('panels.pagesMoveSelection')}
            move
            onPick={(id) => void moveSelection(id)}
          >
            <MenuButton
              className="h-8 w-full justify-between"
              disabled={busy || !moveCount}
              aria-label={t('panels.pagesMoveSelection')}
              aria-description={moveCount ? moveLabel : t('stage.lockedTip')}
              onKeyDown={(event) => {
                // Escape returns focus here. A stray erase key must not delete the selection.
                if (event.key === 'Backspace' || event.key === 'Delete') {
                  event.preventDefault()
                  event.stopPropagation()
                }
              }}
            >
              <span className="truncate">{moveLabel}</span>
            </MenuButton>
          </PagePicker>
        </div>
      )}
      <PagesSplitHandle minPx={minPx} onChange={setPagesPct} />
    </div>
  )
}

/** The Pages section's bottom edge: dragged, or moved with the arrow keys, Home and End. Each step measures the
 *  section and its rail again, so it starts from what is on screen. The separator's value and range are those
 *  measures too: the section also changes height when its content or the window does, not only on a drag. The
 *  browser releases the pointer's capture when the drag ends, which resets the drag. */
function PagesSplitHandle({ minPx, onChange }: { minPx: number; onChange: (pct: number) => void }) {
  const t = useT()
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; pagesPx: number; railPx: number } | null>(null)
  const [sizes, setSizes] = useState({ pagesPx: 0, railPx: 0 })
  useEffect(() => {
    const el = handle.current
    if (!el) return
    const measure = () => {
      const next = measurePages(el)
      setSizes((prev) => (prev.pagesPx === next.pagesPx && prev.railPx === next.railPx ? prev : next))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el.closest('[data-slot="pages-panel"]')!)
    observer.observe(el.closest('[data-slot="panel"]')!)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={handle}
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label={t('panels.pagesResize')}
      aria-valuemin={minPx}
      aria-valuemax={pagesMaxPx(sizes.railPx, minPx)}
      aria-valuenow={Math.round(sizes.pagesPx)}
      data-slot="pages-split"
      className="absolute inset-x-2 top-full h-1.5 cursor-row-resize touch-none rounded-full focus-visible:bg-ink/20 focus-visible:outline-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        drag.current = { y: e.clientY, ...measurePages(e.currentTarget) }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const start = drag.current
        if (!start) return
        e.stopPropagation()
        const px = clampPagesPx(start.pagesPx + e.clientY - start.y, start.railPx, minPx)
        onChange(pagesPctOf(px, start.railPx))
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(e) => {
        const { pagesPx, railPx } = measurePages(e.currentTarget)
        const px = pagesPxAfterKey(e.key, pagesPx, railPx, minPx)
        if (px === undefined) return
        e.preventDefault()
        e.stopPropagation()
        onChange(pagesPctOf(px, railPx))
      }}
    />
  )
}

/** The Pages section and the rail it sits in, both in px. */
function measurePages(handle: HTMLElement) {
  const pages = handle.closest<HTMLElement>('[data-slot="pages-panel"]')!
  const rail = handle.closest<HTMLElement>('[data-slot="panel"]')!
  return { pagesPx: pages.getBoundingClientRect().height, railPx: rail.getBoundingClientRect().height }
}
