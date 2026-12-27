import { useEffect, useRef, useState } from 'react'
import { brandApi } from '@/lib/brands'
import { useT } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { PaletteIcon } from '@/components/ui/icons'
import { Pressable } from '@/components/ui/pressable'
import { MetaLine, Tile, TileBody, TileCover } from '@/components/ui/tile'
import type { BrandContent, BrandSnapshot } from '../../../shared/brands'
import type { ResourceChoice, ResourceVersion } from '../../../shared/tondoResources'
import type { WorkspaceAssets } from './BrandControls'

export function BrandPreview({
  name,
  content,
  base,
  assets,
}: {
  name: string
  content?: BrandContent
  base?: ResourceVersion
  assets: WorkspaceAssets
}) {
  const logo = content?.logos[0]
  const image =
    logo && (assets.find((asset) => asset.id === logo.assetId)?.url ?? (base && brandApi.assetUrl(base, logo.assetId)))
  const font = content?.typography.find(
    (token) =>
      !/^(?:--)?(?:size|text|font-size|weight|font-weight|leading|tracking|line-height|letter-spacing)(?:-|$)/.test(
        token.name,
      ),
  )
  const colors = content?.colors.slice(0, 8)
  return (
    <TileCover aria-hidden>
      <div className="absolute inset-0 flex flex-col">
        <div className="flex min-h-0 flex-1 items-center justify-center px-5">
          {image ? (
            <img src={image} alt="" className="max-h-2/3 max-w-2/3 object-contain" />
          ) : name.trim() ? (
            <span className="truncate text-title font-medium" style={{ fontFamily: font?.value }}>
              {name}
            </span>
          ) : (
            <PaletteIcon size={34} className="text-ink-faint" />
          )}
        </div>
        {!!colors?.length && (
          <div className="flex h-1/4 bg-surface">
            {colors.map((color, i) => (
              <span className="flex-1" key={i} style={{ backgroundColor: color.value }} />
            ))}
          </div>
        )}
      </div>
    </TileCover>
  )
}

export function BrandTile({
  kit,
  assets,
  onOpen,
  onApply,
}: {
  kit: ResourceChoice
  assets: WorkspaceAssets
  onOpen: (snapshot?: BrandSnapshot) => void
  onApply: () => void
}) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  const [snapshot, setSnapshot] = useState<BrandSnapshot>()
  const { id, version } = kit
  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    let current = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        // The title doubles as a fallback if the optional cover preview fails.
        brandApi
          .read({ id, version })
          .then((data) => {
            if (current) setSnapshot(data)
          })
          .catch(() => {})
      },
      { rootMargin: '160px' },
    )
    observer.observe(node)
    return () => {
      current = false
      observer.disconnect()
    }
  }, [id, version])
  return (
    <Tile>
      <Pressable ref={ref} aria-label={kit.name} onClick={() => onOpen(snapshot)}>
        <BrandPreview name={kit.name} content={snapshot?.content} base={kit} assets={assets} />
      </Pressable>
      <TileBody className="flex items-center justify-between gap-2">
        <Pressable className="min-w-0 rounded-row" focus="ring" onClick={() => onOpen(snapshot)}>
          <span className="block truncate text-copy font-medium">{kit.name}</span>
          <MetaLine className="mt-1 flex-wrap">
            {t(`brands.${kit.visibility}`)}
            {t('brands.version', { number: kit.version })}
          </MetaLine>
        </Pressable>
        <Button size="sm" className="phone:min-h-11" onClick={onApply}>
          {t('brands.apply')}
        </Button>
      </TileBody>
    </Tile>
  )
}
