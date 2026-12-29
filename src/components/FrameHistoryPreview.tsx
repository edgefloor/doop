import { memo } from 'react'
import type { FrameVersion } from '../../shared/types'
import { useT } from '../lib/i18n'
import { pressedKey } from '../lib/keys'
import { useAssetTickets } from '../lib/tondoAssets'
import { cn } from '../lib/utils'
import { ComparisonArtwork, useArtworkSize, useInspection, type Inspection } from './ComparisonArtwork'
import { Button } from './ui/button'
import { BlendIcon, PanelsDockedIcon } from './ui/icons'

type Design = Pick<FrameVersion, 'html' | 'width' | 'height'>
export type HistoryView = 'single' | 'compare' | 'changes'

/** One inspection point for the whole visit, including when a new selection
 *  is still loading. Never fall back to showing Current under a saved label. */
export function FrameHistoryPreview({
  selected,
  current,
  title,
  mode,
  setMode,
  retry,
}: {
  selected?: Design
  current?: Design
  title?: string
  mode: HistoryView
  setMode: (view: HistoryView) => void
  retry?: () => void
}) {
  const t = useT()
  const live = t('panels.historyCurrent')
  const paired = !!title && mode === 'compare'
  const changes = !!title && mode === 'changes'
  const { inspectKey, ...inspection } = useInspection(
    extent(selected ?? current, paired || changes ? current : undefined),
  )
  const same =
    selected &&
    current &&
    selected.width === current.width &&
    selected.height === current.height &&
    selected.html === current.html
  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      onKeyDown={(event) => {
        if (!event.altKey && !event.metaKey && !event.ctrlKey && inspectKey(pressedKey(event), event.shiftKey))
          event.preventDefault()
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-1">
        {title && (
          <div className="flex gap-1">
            {(['compare', 'changes'] as const).map((view) => {
              const label = t(view === 'compare' ? 'panels.historyCompare' : 'panels.historyChanges')
              const Icon = view === 'compare' ? PanelsDockedIcon : BlendIcon
              return (
                <Button
                  key={view}
                  variant="bare"
                  size="sm"
                  aria-pressed={mode === view}
                  aria-label={label}
                  title={label}
                  className="h-8 gap-1.5 aria-pressed:bg-paper-deep aria-pressed:text-ink phone:h-10 @max-[400px]:px-1.5 @max-[306px]:w-10"
                  onClick={() => setMode(mode === view ? 'single' : view)}
                >
                  <Icon size="rail" className="@max-[460px]:hidden @max-[306px]:block" />
                  <span className="@max-[306px]:sr-only">{label}</span>
                </Button>
              )
            })}
          </div>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          {([0, 1, 2] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant="bare"
              aria-pressed={value === inspection.zoom}
              className="h-8 tabular-nums aria-pressed:bg-paper-deep aria-pressed:text-ink phone:h-10 @max-[460px]:px-1.5"
              onClick={() => inspection.scale(value)}
            >
              {value === 0 ? t('stage.compareFit') : value * 100 + '%'}
            </Button>
          ))}
        </div>
      </div>
      <div className={cn('grid min-h-0 flex-1 gap-2', paired && 'grid-rows-2 sm:grid-cols-2 sm:grid-rows-1')}>
        <Pane
          title={title ?? live}
          design={title ? selected : current}
          retry={retry}
          changes={changes}
          overlay={changes ? current : undefined}
          inspection={{
            ...inspection,
            scale: (next, at) => {
              inspection.scale(next, at)
              if (changes && next) setMode('compare')
            },
          }}
        />
        {paired && <Pane title={live} design={current} inspection={inspection} />}
      </div>
      {(same || changes) && selected && current && (
        <p role="status" className="text-center text-label text-ink-soft">
          {t(same ? 'panels.historySame' : inspection.zoom ? 'panels.historyChangesHint' : 'panels.historyInspect')}
        </p>
      )}
    </div>
  )
}

function extent(design?: Design, overlay?: Design) {
  return {
    width: Math.max(design?.width ?? 1, overlay?.width ?? 1),
    height: Math.max(design?.height ?? 1, overlay?.height ?? 1),
  }
}

function Pane({
  title,
  design,
  changes,
  overlay,
  retry,
  inspection,
}: {
  title: string
  design?: Design
  changes?: boolean
  overlay?: Design
  retry?: () => void
  inspection: Inspection
}) {
  const t = useT()
  const { area, size } = useArtworkSize()
  const { width, height } = extent(design, overlay)
  // The gesture surface works in fractions. Convert only at its boundary,
  // so clamping a shorter pane never moves the other pane or the saved point.
  const pixels = ({ x, y }: Inspection['point']) => ({ x: x * width, y: y * height })
  const fit = Math.min(1, size.width / width, size.height / height)
  const ratio = inspection.zoom || fit
  const live = t('panels.historyCurrent')
  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2 rounded-card bg-canvas p-3 max-md:p-2">
      <div className="flex items-center gap-2 text-label font-medium">
        <span className="truncate">
          {title}
          {changes && ' · ' + live}
        </span>
        {design && (
          <span className="truncate font-mono text-caption font-normal text-ink-soft">
            {dimensions(design)}
            {overlay && dimensions(overlay) !== dimensions(design) && ' · ' + dimensions(overlay)}
          </span>
        )}
      </div>
      <div ref={area} className="relative grid min-h-0 flex-1 place-items-center overflow-clip">
        {design && (!changes || overlay) ? (
          <ComparisonArtwork
            size={size}
            w={width * ratio}
            h={height * ratio}
            fit={fit}
            label={title}
            zoom={inspection.zoom}
            point={{ x: inspection.point.x / width, y: inspection.point.y / height }}
            pan={(at) => inspection.pan(pixels(at))}
            scale={(zoom, at) => inspection.scale(zoom, at && pixels(at))}
          >
            {/* Blend the opaque papers inside one isolated, scaled plane. A
                trace of the saved artwork keeps tiny differences in context. */}
            <div className={cn('relative isolate bg-ink-faint', overlay && 'brightness-250')} style={{ width, height }}>
              <DocumentPreview title={title} design={design} />
              {overlay && (
                <div className="absolute inset-0 bg-ink-faint opacity-90 mix-blend-difference">
                  <DocumentPreview title={live} design={overlay} />
                </div>
              )}
            </div>
          </ComparisonArtwork>
        ) : (
          <div className="flex flex-col items-center gap-2 text-body text-ink-soft" role="status">
            {retry ? (
              <>
                {t('panels.historyVersionFailed')}
                <Button onClick={retry}>{t('common.retry')}</Button>
              </>
            ) : (
              t('panels.historyLoadingVersion')
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function dimensions({ width, height }: Design) {
  return Math.round(width) + '×' + Math.round(height)
}

const DocumentPreview = memo(function DocumentPreview({ title, design }: { title: string; design: Design }) {
  const html = useAssetTickets(design.html)
  return (
    <iframe
      className="block border-0 bg-white"
      title={title}
      srcDoc={html}
      sandbox=""
      inert
      tabIndex={-1}
      style={{ width: design.width, height: design.height }}
    />
  )
})
