import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { FrameIcon } from '@/components/ui/icons'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TileCover } from '@/components/ui/tile'
import { api } from '@/lib/api'
import { useT } from '@/lib/i18n'
import type { BrandDecisions, BrandTokenChange } from '../../../shared/brands'
import { composeFrameHtml, type FrameResources } from '../../../shared/frameCompose'
import type { Frame } from '../../../shared/types'
import { useBrandData } from './BrandControls'
import { artworkFrames, reviewedResources } from './artwork'

type ArtworkProps = {
  artwork: ReturnType<typeof useBrandArtwork>
  changes: BrandTokenChange[]
  decisions: BrandDecisions
}

export function useBrandArtwork(canvasId: string, changes?: BrandTokenChange[]) {
  const hasChanges = !!changes?.length
  const { data, error, retry } = useBrandData(
    useCallback(() => (hasChanges ? api.getCanvas(canvasId) : Promise.resolve(null)), [canvasId, hasChanges]),
  )
  const resources = useMemo(
    () => ({ tokens: data?.tokens ?? [], themes: data?.tokenThemes ?? [], components: data?.components ?? [] }),
    [data],
  )
  const frames = useMemo(
    () => (data && changes ? artworkFrames(data.frames, resources, changes) : []),
    [data, resources, changes],
  )
  const loading = hasChanges && !error && !data
  return { resources, frames, error, retry, loading, stale: frames === null, expanded: loading || !!frames?.length }
}

export function BrandArtwork({ artwork, changes, decisions }: ArtworkProps) {
  const t = useT()
  const [selected, setSelected] = useState<string>()
  const { resources, frames, error, retry, loading } = artwork
  const frame = frames?.find((item) => item.id === selected) ?? frames?.[0]
  const after = useMemo(() => reviewedResources(resources, changes, decisions), [resources, changes, decisions])

  if (error) return <ArtworkStatus message={t('brands.artworkError')} retry={retry} />
  if (loading) return <ArtworkStatus message={t('common.loading')} />
  if (!frames) return null
  if (!frame) return <ArtworkStatus message={t('brands.artworkEmpty')} />

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 sm:max-md:landscape:gap-1">
      <div className="flex shrink-0 items-center gap-2">
        <FrameIcon className="shrink-0 text-ink-soft" aria-hidden />
        {frames.length > 1 ? (
          <Select value={frame.id} onValueChange={setSelected}>
            <SelectTrigger size="sm" className="phone:h-10" aria-label={t('brands.artworkFrame')} title={frame.name}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[min(400px,calc(100vw-32px))]">
              {frames.map((item) => (
                <SelectItem key={item.id} value={item.id} className="wrap-anywhere phone:min-h-11">
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="truncate text-body font-medium" title={frame.name}>
            {frame.name}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-caption text-ink-soft">
          {Math.round(frame.width)}×{Math.round(frame.height)}
        </span>
      </div>
      <TileCover className="aspect-auto min-h-0 flex-1 grid-cols-2 grid-rows-1 place-items-stretch gap-3 rounded-card border-0 p-3 sm:max-md:landscape:p-1 md:gap-4 md:p-4">
        <ArtworkView frame={frame} resources={resources} label={t('brands.artworkBefore')} />
        <ArtworkView frame={frame} resources={after} label={t('brands.artworkAfter')} />
      </TileCover>
      <p className="text-center text-caption text-ink-soft">{t('brands.artworkHint')}</p>
    </div>
  )
}

function ArtworkStatus({ message, retry }: { message: string; retry?: () => void }) {
  const t = useT()
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-card bg-canvas p-4 text-center text-body text-ink-soft"
    >
      <FrameIcon size={24} className="text-ink-faint" aria-hidden />
      {message}
      {retry && (
        <Button size="sm" onClick={retry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  )
}

function ArtworkView({ frame, resources, label }: { frame: Frame; resources: FrameResources; label: string }) {
  const html = useMemo(() => composeFrameHtml(frame.html, resources), [frame, resources])
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!area.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect)
    })
    observer.observe(area.current)
    return () => observer.disconnect()
  }, [])
  const scale = Math.min(size.width / frame.width, size.height / frame.height)
  return (
    <figure className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2">
      <figcaption className="text-center text-label font-medium">{label}</figcaption>
      <div ref={area} className="relative min-h-0 w-full" style={{ aspectRatio: frame.width / frame.height }}>
        <div
          className="absolute top-1/2 left-1/2 -translate-1/2 overflow-clip bg-white shadow-ring"
          style={{ width: frame.width * scale, height: frame.height * scale }}
        >
          <iframe
            className="pointer-events-none absolute origin-top-left border-0"
            title={label}
            srcDoc={html}
            sandbox=""
            tabIndex={-1}
            style={{ width: frame.width, height: frame.height, transform: `scale(${scale})` }}
          />
        </div>
      </div>
    </figure>
  )
}
