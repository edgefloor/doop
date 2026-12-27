import { useMemo, useState } from 'react'
import type { TemplateSummary } from '../../shared/tondoTemplates'
import { AppRail, railLayout } from '@/components/AppRail'
import { OrbitMark } from '@/components/OrbitMark'
import { TemplateCover } from '@/components/templates/TemplateCover'
import { TemplateDetail } from '@/components/templates/TemplateDetail'
import { TemplateWorkspace } from '@/components/templates/TemplateWorkspace'
import { TemplateSelect } from '@/components/templates/TemplateSelect'
import { useTemplateCatalog } from '@/components/templates/catalog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DashContent, DashHeader, DashLayout, DashMain, DashTitle } from '@/components/ui/dash'
import { EmptyState } from '@/components/ui/empty-state'
import { ArrowRightIcon, GridIcon } from '@/components/ui/icons'
import { Pressable } from '@/components/ui/pressable'
import { SearchField } from '@/components/ui/search-field'
import { Skeleton } from '@/components/ui/skeleton'
import { MetaLine, Tile, TileBody } from '@/components/ui/tile'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'

const grid = 'grid grid-cols-[minmax(0,1fr)] gap-4 xs:grid-cols-[repeat(auto-fill,minmax(265px,1fr))]'

export function Templates({ workspaceId }: { workspaceId: string | null }) {
  const t = useT()
  const { catalog, error, retry } = useTemplateCatalog(workspaceId)
  const [detail, setDetail] = useState<{ versions: TemplateSummary[]; selected: TemplateSummary } | null>(null)

  function pickCanvas() {
    navigate(workspaceId ? '/?scope=' + encodeURIComponent('ws:' + workspaceId) : '/?scope=mine')
  }

  return (
    <DashLayout className={railLayout}>
      <AppRail active="templates" />
      <DashMain className="[background:var(--paper)]">
        <DashHeader variant="bare" className="md:h-auto md:pt-11 md:pl-6 md:pr-11">
          <DashTitle className="flex min-w-0 flex-1 items-center gap-2 text-heading font-semibold tracking-tight md:text-workspace">
            {t('templates.heading')}
            <OrbitMark active={!catalog && error === null} />
          </DashTitle>
          <TemplateWorkspace workspaceId={workspaceId} />
        </DashHeader>
        <DashContent className="pt-1 md:pt-5 md:pl-6 md:pr-11">
          {error !== null ? (
            <EmptyState
              title={t('templates.loadFailed')}
              description={error}
              action={<Button onClick={retry}>{t('common.retry')}</Button>}
            />
          ) : !catalog ? (
            <div className={grid} aria-label={t('common.loading')} aria-busy>
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} index={index} shape="tile" aspect="16/10" />
              ))}
            </div>
          ) : !catalog.groups.length ? (
            <EmptyState
              variant="dashed"
              title={t('templates.empty')}
              description={t('templates.saveHint', { action: t('templates.saveTemplate') })}
              action={
                <Button variant="primary" onClick={pickCanvas}>
                  <GridIcon />
                  {t('templates.pickCanvas')}
                </Button>
              }
            />
          ) : (
            <>
              <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-ink-soft">
                {t('templates.saveHint', { action: t('templates.saveTemplate') })}
                <Button variant="link" size="inline" onClick={pickCanvas}>
                  {t('templates.pickCanvas')}
                  <ArrowRightIcon />
                </Button>
              </div>
              <Gallery groups={catalog.groups} onOpen={(versions, selected) => setDetail({ versions, selected })} />
            </>
          )}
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
  onOpen: (versions: TemplateSummary[], selected: TemplateSummary) => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('')
  const [category, setCategory] = useState('')
  const [tag, setTag] = useState('')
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
    return match ? [{ versions, match }] : []
  })

  return (
    <>
      <div className="mb-5 flex flex-wrap gap-2.5">
        <SearchField
          type="search"
          className="h-10 min-w-0 flex-[2_1_100%] md:h-9 md:flex-[2_1_240px]"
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
          <Button size="inline" variant="link" onClick={reset}>
            {t('templates.reset')}
          </Button>
        </div>
      )}
      {!results.length ? (
        <EmptyState
          variant="dashed"
          title={t('templates.noResults')}
          description={t('templates.tryAgain')}
          action={<Button onClick={reset}>{t('templates.reset')}</Button>}
        />
      ) : (
        <div className={grid}>
          {results.map(({ versions, match }) => (
            <Tile key={match.id}>
              <TemplateCover cover={match.cover} />
              <TileBody className="flex flex-1 flex-col gap-1.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="truncate text-copy font-semibold">{match.name}</h2>
                  <Badge tone="outline">{t('templates.revision', { version: match.version })}</Badge>
                </div>
                {match.description && (
                  <p className="line-clamp-2 text-body text-ink-soft [overflow-wrap:anywhere]">{match.description}</p>
                )}
                <MetaLine
                  className="mt-auto pt-1 text-ink-soft"
                  trailing={<ArrowRightIcon aria-hidden className="ml-auto shrink-0" />}
                >
                  <span>{t(`templates.${match.visibility}`)}</span>
                  {match.category && <span className="truncate">{match.category}</span>}
                  <span className="shrink-0">{t('templates.frames', { count: match.frames.length })}</span>
                </MetaLine>
              </TileBody>
              <Pressable
                className="absolute inset-0 rounded-panel"
                aria-label={match.name}
                onClick={() => onOpen(versions, match)}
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
    <div className="min-w-0 flex-[1_1_120px] md:max-w-[175px]">
      <TemplateSelect
        label={label}
        value={'-' + value}
        onChange={(next) => onChange(next.slice(1))}
        options={[{ value: '-', label }, ...options.map((option) => ({ ...option, value: '-' + option.value }))]}
      />
    </div>
  )
}
