import { useMemo, useState, type MouseEvent } from 'react'
import type { CanvasMeta, WorkspaceSummary } from '../../shared/types'
import { canvasWorkspacePath, indexCanvases, searchCanvases, type CanvasHit } from '../lib/canvasSearch'
import { useLocale, useT, type Translate } from '../lib/i18n'
import { cn } from '../lib/utils'
import { FramePreview, FrameThumb } from './FramePreview'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { IconButton } from './ui/icon-button'
import { HistoryIcon, LayoutTemplateIcon, MoreHorizontalIcon, TrashIcon } from './ui/icons'
import { Pressable } from './ui/pressable'
import { TileCover } from './ui/tile'

function locationOf({ canvas, workspace, owner }: CanvasHit, t: Translate) {
  const place = canvas.workspaceId ? canvasWorkspacePath(canvas, workspace ?? t('rail.workspace')) : t('rail.personal')
  return canvas.shared && owner ? place + ' · ' + t('home.sharedBy', { name: owner }) : place
}

/** Trash is a local filter on the current listing. In particular, never keep a
 * detached copy of a canvas in a destructive dialog after a restore or revocation. */
export function CanvasTrash({
  canvases,
  workspaces,
  query,
  grid,
  onOpen,
  onRestore,
  restoring,
  deletingId,
  onDelete,
  onClear,
}: {
  canvases: CanvasMeta[]
  workspaces: WorkspaceSummary[]
  query: string
  grid: boolean
  onOpen: (canvas: CanvasMeta, item: HTMLElement) => void
  onRestore: (canvas: CanvasMeta) => void
  restoring: boolean
  deletingId?: string
  onDelete: (id: string, expectedUpdatedAt: number) => void
  onClear: () => void
}) {
  const t = useT()
  const { locale } = useLocale()
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
    [locale],
  )
  const index = useMemo(() => indexCanvases(canvases, workspaces), [canvases, workspaces])
  const results = useMemo(() => searchCanvases(index, query), [index, query])
  const unavailable = t('inspector.noImagePreview')
  // A refresh may invalidate the warning, but must never silently change what it authorizes.
  const [review, setReview] = useState<{ id: string; updatedAt: number; location: string }>()
  const target =
    review &&
    results.find(
      (hit) =>
        hit.canvas.id === review.id &&
        hit.canvas.canManage &&
        hit.canvas.updatedAt === review.updatedAt &&
        locationOf(hit, t) === review.location,
    )
  if (review && !target) setReview(undefined)

  if (!results.length)
    return (
      <div role="status" className="mt-8 flex flex-col items-center gap-3 text-copy wrap-anywhere text-ink-soft">
        <p>{canvases.length ? t('rail.noMatch', { query: query.trim() }) : t('home.trashEmpty')}</p>
        {canvases.length > 0 && <Button onClick={onClear}>{t('rail.clearSearch')}</Button>}
      </div>
    )

  return (
    <>
      <div
        className={cn(
          'mt-4',
          grid
            ? 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-x-5 gap-y-7 xl:gap-x-6'
            : 'divide-y divide-line-soft overflow-hidden rounded-panel border border-line bg-surface',
        )}
      >
        {results.map((hit) => {
          const { canvas, duplicate } = hit
          const location = locationOf(hit, t)
          const open = (event: MouseEvent<HTMLButtonElement>) => onOpen(canvas, event.currentTarget)
          const infoId = 'trash-' + canvas.id
          const empty = <LayoutTemplateIcon aria-hidden className="text-ink-faint" />
          return (
            <div
              key={canvas.id}
              className={cn(
                'group relative min-w-0',
                grid
                  ? 'flex flex-col'
                  : 'flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 hover:bg-paper sm:flex-nowrap sm:px-4',
              )}
            >
              <Pressable
                data-home-id={canvas.id}
                onClick={open}
                focus="ring"
                className={cn(
                  'min-w-0 rounded-control',
                  grid ? 'flex-1' : 'flex basis-full items-center gap-3 sm:flex-1',
                )}
              >
                {grid ? (
                  <TileCover
                    aspect="16/10"
                    className="rounded-panel border border-line-soft transition-colors group-hover:border-ink-faint"
                  >
                    <FramePreview
                      frameId={canvas.previewFrameId}
                      fit={canvas.fitPreview}
                      empty={empty}
                      unavailable={unavailable}
                    />
                  </TileCover>
                ) : (
                  <FrameThumb
                    frameId={canvas.previewFrameId}
                    fit={canvas.fitPreview}
                    empty={empty}
                    unavailable={unavailable}
                  />
                )}
                <span id={infoId} className={cn('block min-w-0 flex-1', grid && 'px-0.5 pt-3')}>
                  <span className="flex items-center gap-2">
                    <span
                      title={canvas.name}
                      className={cn(
                        'min-w-0 wrap-anywhere font-semibold tracking-tight',
                        grid ? 'text-lead/5' : 'text-body',
                      )}
                    >
                      {canvas.name}
                    </span>
                    {duplicate && (
                      <span className="shrink-0 font-mono text-micro text-ink-soft">#{canvas.id.slice(-5)}</span>
                    )}
                  </span>
                  <span className="mt-1 block text-label wrap-anywhere text-ink-soft">{location}</span>
                  <span className="mt-0.5 block text-caption text-ink-soft">
                    {t('home.edited', { time: date.format(canvas.updatedAt) })} ·{' '}
                    {t('home.frames', { count: canvas.frameCount })}
                  </span>
                </span>
              </Pressable>
              <div className={cn('flex shrink-0 items-center gap-1', grid ? 'mt-3 px-0.5' : 'ml-auto')}>
                <Button
                  size="sm"
                  className="pointer-coarse:min-h-10"
                  aria-describedby={infoId}
                  disabled={restoring || !!deletingId}
                  onClick={() => onRestore(canvas)}
                >
                  <HistoryIcon aria-hidden /> {t('home.restoreCanvas')}
                </Button>
                {canvas.canManage && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        aria-label={t('home.actionsFor', { name: canvas.name })}
                        aria-describedby={infoId}
                        className="pointer-coarse:size-10"
                        disabled={restoring || !!deletingId}
                      >
                        <MoreHorizontalIcon size={19} />
                      </IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent width="md">
                      <DropdownMenuItem onSelect={() => onRestore(canvas)}>
                        <HistoryIcon /> {t('home.restoreCanvas')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        tone="danger"
                        onSelect={() => setReview({ id: canvas.id, updatedAt: canvas.updatedAt, location })}
                      >
                        <TrashIcon /> {t('home.deleteForever')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {review && target && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setReview(undefined)}
          title={<span className="wrap-anywhere">{t('home.deleteTitle', { name: target.canvas.name })}</span>}
          description={
            <>
              <span className="mt-3 mb-4 flex items-center gap-3">
                <FrameThumb
                  frameId={target.canvas.previewFrameId}
                  fit={target.canvas.fitPreview}
                  unavailable={unavailable}
                  empty={<LayoutTemplateIcon />}
                />
                <span className="min-w-0 wrap-anywhere">
                  {locationOf(target, t)} ·{' '}
                  <span className="font-mono text-caption">#{target.canvas.id.slice(-5)}</span>
                  <span className="block text-caption">
                    {t('home.edited', { time: date.format(target.canvas.updatedAt) })}
                  </span>
                </span>
              </span>
              {t('home.deleteDescription')}
            </>
          }
          confirmLabel={t('home.deleteForever')}
          destructive
          onConfirm={() => onDelete(review.id, review.updatedAt)}
        />
      )}
    </>
  )
}
