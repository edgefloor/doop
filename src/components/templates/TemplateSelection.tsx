import { useMemo, useRef, useState } from 'react'
import type { TemplatePublish, TemplateSource } from '../../../shared/tondoTemplates'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { EyeClosedIcon, ImageIcon, LockIcon } from '@/components/ui/icons'
import { SearchField } from '@/components/ui/search-field'
import { SelectionBarAction } from '@/components/ui/selection-bar'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type Selection = NonNullable<TemplatePublish['selection']>
type Props = {
  source: TemplateSource
  selection: Selection
  onChange: (selection: Selection) => void
  busy: boolean
  readOnly?: boolean
  initialSearch?: string
  onRenderCover?: (frameId: string) => void
  rendering?: string
}

type Frame = TemplateSource['frames'][number]

function FrameDetails({ frame }: { frame: Frame }) {
  const t = useT()
  return (
    <>
      {frame.hidden && (
        <span title={t('templates.frameHidden')}>
          <EyeClosedIcon size="rail" />
          <span className="sr-only">{t('templates.frameHidden')}</span>
        </span>
      )}
      {frame.locked && (
        <span title={t('templates.frameLocked')}>
          <LockIcon size="rail" />
          <span className="sr-only">{t('templates.frameLocked')}</span>
        </span>
      )}
      <span className="shrink-0 font-mono text-caption">
        {Math.round(frame.width)} × {Math.round(frame.height)}
      </span>
    </>
  )
}

export function TemplateSelection({
  source,
  selection,
  onChange,
  busy,
  readOnly,
  initialSearch,
  onRenderCover,
  rendering,
}: Props) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const searchable = source.pages.length + source.frames.length > 5
  const [query, setQuery] = useState(searchable ? (initialSearch ?? '') : '')
  const search = query.trim().toLowerCase()
  const pages = new Set(selection.pageIds)
  const frames = new Set(selection.frameIds)
  const groups = useMemo(() => {
    const byPage = new Map<string, Frame[]>()
    for (const frame of source.frames) {
      const group = byPage.get(frame.pageId)
      if (group) group.push(frame)
      else byPage.set(frame.pageId, [frame])
    }
    return byPage
  }, [source.frames])

  const shown = source.pages.flatMap((page) => {
    const all = groups.get(page.id) ?? []
    const match = !search || page.name.toLowerCase().includes(search)
    const rows = match ? all : all.filter((frame) => frame.name.toLowerCase().includes(search))
    return match || rows.length ? [{ page, rows }] : []
  })

  // When everything is already selected, offer a shortcut to keep just the matches.
  const narrow =
    search &&
    shown.length > 0 &&
    pages.size === source.pages.length &&
    frames.size === source.frames.length &&
    (shown.length < source.pages.length ||
      shown.some(({ page, rows }) => rows.length !== (groups.get(page.id)?.length ?? 0)))
  function selectShown() {
    if (narrow) {
      pages.clear()
      frames.clear()
    }
    toggle(shown, true)
  }

  // Page checkboxes act on the search results only.
  // Keep the parent of any selected frame outside those results.
  function toggle(items: typeof shown, include: boolean) {
    for (const { page, rows } of items) {
      for (const frame of rows) {
        if (include) frames.add(frame.id)
        else frames.delete(frame.id)
      }
      if (include) pages.add(page.id)
      else if (!groups.get(page.id)?.some((frame) => frames.has(frame.id))) pages.delete(page.id)
    }
    onChange({ pageIds: [...pages], frameIds: [...frames] })
  }

  return (
    <fieldset disabled={busy} className="min-w-0">
      <legend className="sr-only">{t('templates.templateContents', { pages: pages.size, frames: frames.size })}</legend>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span role="status" className="text-label font-medium text-ink-soft tabular-nums">
          {t('templates.selectionCounts', {
            pages: `${pages.size}/${source.pages.length}`,
            frames: `${frames.size}/${source.frames.length}`,
          })}
        </span>
        {!readOnly && (
          <div className="flex gap-3">
            <SelectionBarAction className="min-h-8 phone:min-h-10" disabled={!shown.length} onClick={selectShown}>
              {t(narrow ? 'templates.onlyMatches' : search ? 'templates.selectShown' : 'canvas.selectAll')}
            </SelectionBarAction>
            <SelectionBarAction
              className="min-h-8 phone:min-h-10"
              disabled={!shown.length}
              onClick={() => toggle(shown, false)}
            >
              {t(search ? 'templates.clearShown' : 'canvas.clear')}
            </SelectionBarAction>
          </div>
        )}
      </div>
      {searchable && (
        <SearchField
          type="search"
          className="mb-2 phone:h-9"
          aria-label={t('templates.searchContents')}
          placeholder={t('templates.searchContents')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
        />
      )}
      <div
        ref={list}
        className={cn(
          'max-h-48 scroll-pt-11 divide-y divide-line-soft overflow-y-auto overscroll-contain rounded-control bg-sub px-1 text-body',
          searchable && 'h-48',
          searchable && !onRenderCover && 'max-[360px]:h-40 sm:h-64 sm:max-h-64',
        )}
      >
        {!shown.length && (
          <p role="status" className="px-2 py-4 text-center text-ink-soft">
            {t('templates.noMatchingContents')}
          </p>
        )}
        {shown.map(({ page, rows }) => {
          const count = rows.filter((frame) => frames.has(frame.id)).length
          const partial = count > 0 && count < rows.length
          return (
            <div key={page.id} className="py-1">
              <label className="sticky top-0 z-10 flex min-h-9 cursor-pointer items-center gap-2 rounded-row bg-sub px-2 font-medium hover:bg-paper-deep phone:min-h-10">
                {!readOnly && (
                  <Checkbox
                    checked={rows.length ? count === rows.length : pages.has(page.id)}
                    ref={(input) => {
                      if (input) input.indeterminate = partial
                    }}
                    boxClassName={partial ? 'border-ink bg-ink after:h-0.5 after:w-2.5 after:bg-paper' : undefined}
                    onChange={(event) => toggle([{ page, rows }], event.target.checked)}
                  />
                )}
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere] max-md:py-1 md:truncate" title={page.name}>
                  {page.name}
                </span>
                {rows.length > 0 && (
                  <span className="font-mono text-caption text-ink-soft">
                    {count}/{rows.length}
                  </span>
                )}
              </label>
              {rows.map((frame) => (
                <div key={frame.id} className="flex items-center rounded-row pr-1 pl-7 hover:bg-paper-deep">
                  <label className="relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 text-ink-soft phone:min-h-10">
                    {!readOnly && (
                      <Checkbox
                        checked={frames.has(frame.id)}
                        onChange={(event) => toggle([{ page, rows: [frame] }], event.target.checked)}
                      />
                    )}
                    <span
                      className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere] max-md:py-1 md:truncate"
                      title={frame.name}
                    >
                      {frame.name}
                    </span>
                    <FrameDetails frame={frame} />
                  </label>
                  {onRenderCover &&
                    (rendering === frame.id ? (
                      <span role="status" className="text-caption text-ink-soft">
                        {t('common.loading')}
                      </span>
                    ) : (
                      <IconButton
                        aria-label={t('templates.useCover', { name: frame.name })}
                        disabled={!frames.has(frame.id)}
                        onClick={() => onRenderCover(frame.id)}
                      >
                        <ImageIcon />
                      </IconButton>
                    ))}
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}
