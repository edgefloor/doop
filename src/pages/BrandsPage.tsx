import { useRef, useState } from 'react'
import { AppRail, railLayout } from '@/components/AppRail'
import { ApplyBrand, CanvasTarget } from '@/components/brands/ApplyBrand'
import { brandError, LoadError, useBrandData } from '@/components/brands/BrandControls'
import { BrandEditor } from '@/components/brands/BrandEditor'
import { BrandTile } from '@/components/brands/BrandPreview'
import { NewBrand } from '@/components/brands/NewBrand'
import { Button } from '@/components/ui/button'
import { DashContent, DashHeader, DashLayout, DashMain, DashSubtitle, DashTitle } from '@/components/ui/dash'
import { EmptyState } from '@/components/ui/empty-state'
import { PaletteIcon, PlusIcon, SearchIcon } from '@/components/ui/icons'
import { SearchField } from '@/components/ui/search-field'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api'
import { brandApi, brandsPath } from '@/lib/brands'
import { navigate } from '@/lib/navigate'
import { useTondo } from '@/lib/tondo'
import { useT } from '@/lib/i18n'
import type { BrandSave, BrandSnapshot } from '../../shared/brands'
import type { ResourceChoice, ResourceVersion } from '../../shared/tondoResources'

const grid = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,248px),1fr))] gap-4 xl:gap-5'

function latestKits(versions: ResourceChoice[]) {
  const latest = new Map<string, ResourceChoice>()
  for (const kit of versions) {
    if ((latest.get(kit.id)?.version ?? 0) < kit.version) latest.set(kit.id, kit)
  }
  return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function WorkspacePicker() {
  const t = useT()
  const workspaces = useBrandData(api.listWorkspaces)
  const id = new URLSearchParams(location.search).get('workspaceId')
  if (!workspaces.data?.workspaces.length && !id) return null
  return (
    <Select
      value={id ?? 'personal:'}
      onValueChange={(value) => {
        if (value) navigate(brandsPath(value === 'personal:' ? undefined : value))
      }}
    >
      <SelectTrigger className="max-w-full max-md:h-11 sm:max-w-52" aria-label={t('rail.workspaces')}>
        <SelectValue placeholder={t('rail.workspaces')} />
      </SelectTrigger>
      <SelectContent className="max-w-[calc(100vw-32px)]">
        <SelectItem value="personal:">{t('brands.personal')}</SelectItem>
        {workspaces.data?.workspaces.map((space) => (
          <SelectItem key={space.id} value={space.id} className="wrap-anywhere max-md:min-h-11">
            {space.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type Screen =
  | { kind: 'gallery' }
  | { kind: 'loading'; kit: ResourceVersion; error?: string }
  | { kind: 'editor'; initial: BrandSave; saved: boolean }

export default function BrandsPage() {
  const t = useT()
  const hosted = useTondo()
  const params = new URLSearchParams(location.search)
  const targetId = params.get('apply') ?? ''
  const extract = params.get('extract') ?? ''
  const [creating, setCreating] = useState<string | null>(extract || null)
  const [application, setApplication] = useState<ResourceChoice>()
  const searchInput = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const [screen, setScreen] = useState<Screen>({ kind: 'gallery' })
  const [published, setPublished] = useState<ResourceChoice[]>([])
  const catalog = useBrandData(brandApi.list)
  const assets = useBrandData(brandApi.assets)
  const versions = [
    ...published,
    ...(catalog.data ?? []).filter(
      (item) => !published.some((kit) => kit.id === item.id && kit.version === item.version),
    ),
  ]
  const latest = latestKits(versions)
  const kits = latest.filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()))

  function show({ id, version, name, visibility, content }: BrandSnapshot, saved = false) {
    if (saved) {
      setPublished((items) => [{ id, version, name, visibility }, ...items])
      setSearch('')
    }
    setScreen({ kind: 'editor', initial: { base: { id, version }, name, visibility, content }, saved })
  }

  async function open(kit: ResourceVersion) {
    setScreen({ kind: 'loading', kit })
    try {
      show(await brandApi.read({ id: kit.id, version: kit.version }))
    } catch (e) {
      setScreen({ kind: 'loading', kit, error: brandError(e) })
    }
  }

  const back = () => setScreen({ kind: 'gallery' })
  return (
    <DashLayout className={railLayout}>
      <AppRail active="brands" />
      <DashMain className="[background:var(--paper)]">
        {screen.kind === 'editor' ? (
          <BrandEditor
            key={screen.initial.base ? screen.initial.base.id + ':' + screen.initial.base.version : 'new'}
            initial={screen.initial}
            saved={screen.saved}
            versions={versions}
            assets={assets}
            onSave={(kit) => show(kit, true)}
            onApply={setApplication}
            onOpen={open}
            onBack={back}
          />
        ) : screen.kind === 'loading' ? (
          <>
            <DashHeader variant="bare">{screen.error && <Button onClick={back}>{t('common.back')}</Button>}</DashHeader>
            <DashContent>
              {screen.error ? (
                <LoadError error={screen.error} retry={() => void open(screen.kit)} />
              ) : (
                <div role="status" aria-label={t('common.loading')} className="mx-auto grid max-w-[1080px] gap-4">
                  <Skeleton className="h-8 w-1/3" />
                  <Skeleton shape="card" />
                  <Skeleton shape="card" index={1} />
                </div>
              )}
            </DashContent>
          </>
        ) : (
          <>
            <DashHeader variant="bare" className="md:hidden" />
            <DashContent className="pt-2 md:pt-10 lg:pr-10">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  <DashTitle className="font-semibold tracking-tight md:text-workspace">{t('brands.title')}</DashTitle>
                  {hosted ? (
                    <span className="max-w-52 truncate text-copy text-ink-soft">{hosted.org.name}</span>
                  ) : (
                    <WorkspacePicker />
                  )}
                </div>
                {(versions.length > 0 || catalog.error) && (
                  <Button className="max-md:min-h-11" variant="primary" onClick={() => setCreating('')}>
                    <PlusIcon />
                    {t('brands.newKit')}
                  </Button>
                )}
              </div>
              <DashSubtitle className="mb-6 max-w-[70ch] text-copy">{t('brands.intro')}</DashSubtitle>
              {versions.length > 0 && (
                <div className="mb-5 flex flex-wrap items-center gap-3">
                  <SearchField
                    ref={searchInput}
                    type="search"
                    className="h-11 min-w-0 flex-1 sm:max-w-sm md:h-9"
                    value={search}
                    aria-label={t('brands.search')}
                    placeholder={t('brands.search')}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  {search.trim() && kits.length > 0 && (
                    <span role="status" className="text-label text-ink-soft tabular-nums">
                      {t('community.visibleOf', { visible: kits.length, total: latest.length })}
                    </span>
                  )}
                </div>
              )}
              {targetId && <CanvasTarget id={targetId} versions={versions} onUpdate={setApplication} />}
              {catalog.error && <LoadError error={catalog.error} retry={catalog.retry} />}
              {kits.length ? (
                <div className={grid}>
                  {kits.map((kit) => (
                    <BrandTile
                      key={kit.id + ':' + kit.version}
                      kit={kit}
                      assets={assets.data ?? []}
                      onOpen={(snapshot) => (snapshot ? show(snapshot) : void open(kit))}
                      onApply={() => setApplication(kit)}
                    />
                  ))}
                </div>
              ) : !catalog.data ? (
                !catalog.error && (
                  <div className={grid} role="status" aria-label={t('common.loading')} aria-busy>
                    {[0, 1, 2, 3].map((index) => (
                      <Skeleton shape="tile" index={index} key={index} />
                    ))}
                  </div>
                )
              ) : search.trim() ? (
                <EmptyState
                  variant="dashed"
                  role="status"
                  illustration={<SearchIcon size={28} className="text-ink-soft" />}
                  title={t('brands.noResults')}
                  description={<span className="wrap-anywhere">“{search.trim()}”</span>}
                  action={
                    <Button
                      className="max-md:min-h-11"
                      onClick={() => {
                        setSearch('')
                        searchInput.current?.focus()
                      }}
                    >
                      {t('templates.reset')}
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  variant="dashed"
                  className="border-solid bg-surface/60 py-12 md:py-16"
                  illustration={
                    <div aria-hidden className="flex items-center -space-x-3">
                      <span className="size-12 rounded-full bg-(--graphite) ring-2 ring-surface" />
                      <span className="size-12 rounded-full bg-(--silver) ring-2 ring-surface" />
                      <span className="grid size-12 place-items-center rounded-full bg-surface text-ink shadow-ring">
                        <PaletteIcon size={25} />
                      </span>
                    </div>
                  }
                  title={t('brands.empty')}
                  description={t('brands.sourceHint')}
                  action={
                    <Button variant="primary" className="max-md:min-h-11" onClick={() => setCreating('')}>
                      <PlusIcon />
                      {t('brands.newKit')}
                    </Button>
                  }
                />
              )}
            </DashContent>
          </>
        )}
        {creating !== null && (
          <NewBrand
            extract={creating}
            onClose={() => setCreating(null)}
            onDraft={(initial) => {
              setCreating(null)
              setScreen({ kind: 'editor', initial, saved: false })
            }}
          />
        )}
        {application && (
          <ApplyBrand
            kit={application}
            versions={versions}
            targetId={targetId}
            onClose={() => setApplication(undefined)}
          />
        )}
      </DashMain>
    </DashLayout>
  )
}
