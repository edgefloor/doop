import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TemplateSummary } from '../../shared/tondoTemplates'
import { AppRail, railLayout } from '@/components/AppRail'
import { TemplateCover } from '@/components/templates/TemplateCover'
import { TemplateDetail } from '@/components/templates/TemplateDetail'
import { TemplateWorkspace } from '@/components/templates/TemplateWorkspace'
import { TemplateSelect } from '@/components/templates/TemplateSelect'
import { useTemplateCatalog } from '@/components/templates/catalog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DashContent, DashHeader, DashLayout, DashMain, DashSubtitle, DashTitle } from '@/components/ui/dash'
import { EmptyState } from '@/components/ui/empty-state'
import { ArrowRightIcon, FrameIcon, GridIcon, LayoutTemplateIcon, PageIcon, SearchIcon } from '@/components/ui/icons'
import { Pressable } from '@/components/ui/pressable'
import { SearchField } from '@/components/ui/search-field'
import { Skeleton } from '@/components/ui/skeleton'
import { MetaLine, Tile, TileBody } from '@/components/ui/tile'
import { authClient } from '@/lib/auth'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'

const grid = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,248px),1fr))] gap-4 xl:gap-5'

export function Templates({ workspaceId }: { workspaceId: string | null }) {
  const t = useT()
  const { catalog, error, retry } = useTemplateCatalog(workspaceId)
  const [detail, setDetail] = useState<{
    versions: TemplateSummary[]
    selected: TemplateSummary
    initialSearch?: string
  } | null>(null)

  function pickCanvas() {
    navigate(workspaceId ? '/?scope=' + encodeURIComponent('ws:' + workspaceId) : '/?scope=mine')
  }

  return (
    <DashLayout className={railLayout}>
      <AppRail active="templates" />
      <DashMain className="[background:var(--paper)]">
        <DashHeader variant="bare" className="md:hidden" />
        <DashContent className="pt-2 md:pt-10 lg:pr-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <DashTitle className="font-semibold tracking-tight md:text-workspace">{t('templates.heading')}</DashTitle>
              <TemplateWorkspace workspaceId={workspaceId} />
            </div>
            {!!catalog?.groups.length && (
              <Button className="max-md:min-h-11" variant="primary" onClick={pickCanvas}>
                <GridIcon />
                {t('templates.pickCanvas')}
              </Button>
            )}
          </div>
          {!!catalog?.groups.length && (
            <DashSubtitle className="max-w-[70ch] text-copy">
              {t('templates.saveHint', { action: t('templates.saveTemplate') })}
            </DashSubtitle>
          )}
          <div className="mt-6">
            {error !== null ? (
              <EmptyState
                variant="dashed"
                role="alert"
                className="wrap-anywhere"
                title={t('templates.loadFailed')}
                description={error}
                action={
                  <Button className="max-md:min-h-11" onClick={retry}>
                    {t('common.retry')}
                  </Button>
                }
              />
            ) : !catalog ? (
              <div className={grid} role="status" aria-label={t('common.loading')} aria-busy>
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} index={index} shape="tile" aspect="16/10" />
                ))}
              </div>
            ) : !catalog.groups.length ? (
              <EmptyState
                variant="dashed"
                className="border-solid bg-surface/60 py-12 md:py-16"
                illustration={
                  <div aria-hidden className="relative grid h-12 w-16 place-items-center">
                    <span className="absolute inset-0 -rotate-12 rounded-row bg-(--silver) shadow-ring" />
                    <span className="grid size-full rotate-6 place-items-center rounded-row bg-(--graphite) text-(--silver) shadow-ring">
                      <LayoutTemplateIcon size={28} />
                    </span>
                  </div>
                }
                title={t('templates.empty')}
                description={t('templates.saveHint', { action: t('templates.saveTemplate') })}
                action={
                  <Button variant="primary" className="max-md:min-h-11" onClick={pickCanvas}>
                    <GridIcon />
                    {t('templates.pickCanvas')}
                  </Button>
                }
              />
            ) : (
              <Gallery
                groups={catalog.groups}
                onOpen={(versions, selected, initialSearch) => setDetail({ versions, selected, initialSearch })}
              />
            )}
          </div>
        </DashContent>
      </DashMain>
      {detail && <TemplateDetail {...detail} workspaceId={workspaceId} onClose={() => setDetail(null)} />}
    </DashLayout>
  )
}

function Gallery({
  groups,
  onOpen,
}: {
  groups: TemplateSummary[][]
  onOpen: (versions: TemplateSummary[], selected: TemplateSummary, initialSearch?: string) => void
}) {
  const t = useT()
  const searchInput = useRef<HTMLInputElement>(null)
  const { data: session } = authClient.useSession()
  // Keep the search on this history entry so Back can find the same tile
  // even when a new version arrived while the copy was being edited.
  const [saved] = useState(() => {
    const last = history.state?.templates
    return session && last?.user === session.user.id ? last : undefined
  })
  const [query, setQuery] = useState<string>(saved?.query ?? '')
  const [scope, setScope] = useState<string>(saved?.scope ?? '')
  const [category, setCategory] = useState<string>(saved?.category ?? '')
  const [tag, setTag] = useState<string>(saved?.tag ?? '')
  const origin = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!saved) return
    origin.current?.focus({ preventScroll: true })
    origin.current?.scrollIntoView({ block: 'nearest' })
    history.replaceState({ ...history.state, templates: undefined }, '')
  }, [saved])
  const { categories, tags, scopes } = useMemo(() => {
    const versions = groups.flat()
    return {
      categories: [...new Set(versions.map((v) => v.category).filter(Boolean))].sort(),
      tags: [...new Set(versions.flatMap((v) => v.tags))].sort(),
      scopes: [...new Set(versions.map((v) => v.visibility))],
    }
  }, [groups])
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const filtered = terms.length > 0 || scope || category || tag
  function reset() {
    setQuery('')
    setScope('')
    setCategory('')
    setTag('')
    searchInput.current?.focus()
  }

  // A renamed or recategorized template should still be findable by its old name.
  const results = groups.flatMap((versions) => {
    const match = versions.find((v) => {
      if ((scope && v.visibility !== scope) || (category && v.category !== category) || (tag && !v.tags.includes(tag)))
        return false
      if (!terms.length) return true
      const text = [v.name, v.description, v.category, ...v.tags, ...v.frames, ...v.pages, v.lesson?.id]
        .join(' ')
        .toLowerCase()
      return terms.every((term) => text.includes(term))
    })
    if (!match) return []
    // Surface the reason for a match buried in the contents. A template's
    // own name, tags and description shouldn't filter its frame list.
    const metadata = [match.name, match.description, match.category, ...match.tags, match.lesson?.id]
      .join(' ')
      .toLowerCase()
    const contentTerm = terms.find((term) => !metadata.includes(term))
    const page = contentTerm && match.pages.find((name) => name.toLowerCase().includes(contentTerm))
    const frame = contentTerm && !page && match.frames.find((name) => name.toLowerCase().includes(contentTerm))
    return [{ versions, match, contentTerm, page, frame }]
  })

  return (
    <>
      <div className="mb-5 flex flex-wrap gap-2.5 max-md:[&_[data-slot=select-trigger]]:h-11">
        <SearchField
          ref={searchInput}
          type="search"
          className="h-11 min-w-0 flex-[2_1_100%] md:h-9 lg:flex-[2_1_240px] lg:max-w-sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('templates.search')}
          aria-label={t('templates.search')}
        />
        <Filter
          label={t('templates.allScopes')}
          value={scope}
          onChange={setScope}
          options={scopes.map((value) => ({ value, label: t(`templates.${value}`) }))}
        />
        <Filter
          label={t('templates.allCategories')}
          value={category}
          onChange={setCategory}
          options={categories.map((value) => ({ value, label: value }))}
        />
        <Filter
          label={t('templates.allTags')}
          value={tag}
          onChange={setTag}
          options={tags.map((value) => ({ value, label: value }))}
        />
      </div>
      {filtered && results.length > 0 && (
        <div className="mb-4 flex items-center gap-3 text-caption text-ink-soft">
          <span role="status">{t('community.visibleOf', { visible: results.length, total: groups.length })}</span>
          <Button size="inline" className="max-md:min-h-11" variant="link" onClick={reset}>
            {t('templates.reset')}
          </Button>
        </div>
      )}
      {!results.length ? (
        <EmptyState
          variant="dashed"
          role="status"
          illustration={<SearchIcon size={28} className="text-ink-soft" />}
          title={t('templates.noResults')}
          description={t('templates.tryAgain')}
          action={
            <Button className="max-md:min-h-11" onClick={reset}>
              {t('templates.reset')}
            </Button>
          }
        />
      ) : (
        <div className={grid}>
          {results.map(({ versions, match, contentTerm, page, frame }) => (
            <Tile key={match.id} tone="solid" className="transition-shadow hover:shadow-elevation-1-hover">
              <TemplateCover cover={match.cover} pages={match.pages} />
              <TileBody className="flex flex-1 flex-col gap-1.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="truncate text-lead font-semibold tracking-tight" title={match.name}>
                    {match.name}
                  </h2>
                  <Badge tone="outline">{t('templates.revision', { version: match.version })}</Badge>
                </div>
                {(page || frame) && (
                  <div className="flex items-center gap-1.5 text-body">
                    {page ? <PageIcon size="rail" aria-hidden /> : <FrameIcon size="rail" aria-hidden />}
                    <span className="truncate">{page || frame}</span>
                  </div>
                )}
                {match.description && (
                  <p className="line-clamp-2 text-body text-ink-soft [overflow-wrap:anywhere]">{match.description}</p>
                )}
                <MetaLine
                  className="mt-auto pt-1 text-ink-soft"
                  trailing={
                    <ArrowRightIcon
                      aria-hidden
                      className="ml-auto shrink-0 group-hover:text-ink group-focus-within:text-ink"
                    />
                  }
                >
                  <span className="truncate">{t(`templates.${match.visibility}`)}</span>
                  {match.category && <span className="truncate">{match.category}</span>}
                  <span className="shrink-0">{t('templates.frames', { count: match.frames.length })}</span>
                </MetaLine>
              </TileBody>
              <Pressable
                className="absolute inset-0 rounded-panel"
                aria-label={match.name}
                ref={match.id === saved?.id ? origin : undefined}
                onClick={() => {
                  const templates = { user: session?.user.id, id: match.id, query, scope, category, tag }
                  history.replaceState({ ...history.state, templates }, '')
                  onOpen(versions, match, contentTerm)
                }}
              />
            </Tile>
          ))}
        </div>
      )}
    </>
  )
}

function Filter({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  if (!options.length) return null
  return (
    <div className="min-w-0 flex-[1_1_128px] lg:max-w-44">
      <TemplateSelect
        label={label}
        value={'-' + value}
        onChange={(next) => onChange(next.slice(1))}
        options={[{ value: '-', label }, ...options.map((option) => ({ ...option, value: '-' + option.value }))]}
      />
    </div>
  )
}
