import { useState } from 'react'
import type { OrbitFrameChange, OrbitReview } from '../../shared/types'
import { getLocale, useT } from '../lib/i18n'
import { FrameHistoryModal } from './FrameHistoryModal'
import { visitTaskFrame } from './TaskActions'
import { Button } from './ui/button'
import { ArrowRightIcon } from './ui/icons'
import { Pressable } from './ui/pressable'

export function OrbitChanges({
  review,
  frameNames,
}: {
  review: OrbitReview & { previous?: true }
  frameNames: ReadonlyMap<string, string>
}) {
  const t = useT()
  const [picked, setPicked] = useState<OrbitFrameChange>()
  const time = new Date(review.at).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'medium' })
  const title = t(review.previous ? 'panels.orbitEarlierChanges' : 'panels.orbitChanges')
  return (
    <section aria-label={title} className="rounded-control bg-sub p-2 text-label">
      <h4 className="mb-1 flex flex-wrap items-baseline justify-between gap-x-1 font-medium">
        {title}
        <span className="text-caption font-normal text-ink-soft">{time}</span>
      </h4>
      {review.frames.map((change) => {
        const { frameId } = change
        const exists = frameNames.has(frameId)
        const name = exists ? frameNames.get(frameId) || t('canvas.untitled') : t('panels.protoScreenGone')
        return (
          <div key={frameId} className="flex items-center gap-1">
            <Pressable
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-row py-1 text-left hover:bg-paper-deep phone:min-h-10"
              disabled={!exists}
              title={exists ? t('panels.activityGoTo', { name }) : undefined}
              onClick={() => visitTaskFrame(frameId)}
            >
              <span className="text-caption text-ink-soft">
                {t(change.kind === 'created' ? 'panels.orbitCreated' : 'panels.orbitChanged')}
              </span>
              <span className="truncate">{name}</span>
              {exists && <ArrowRightIcon size="rail" className="shrink-0 text-ink-faint" />}
            </Pressable>
            {exists && change.beforeId && (
              <Button
                variant="bare"
                size="sm"
                className="phone:min-h-10"
                aria-label={t('panels.orbitCompare', { name })}
                onClick={() => setPicked(change)}
              >
                {t('panels.historyCompare')}
              </Button>
            )}
          </div>
        )
      })}
      {review.truncated && <p className="text-caption text-ink-soft">{t('panels.orbitTruncated')}</p>}
      {picked && (
        <FrameHistoryModal
          frame={{ id: picked.frameId }}
          review={{ id: review.id, change: picked }}
          onClose={() => setPicked(undefined)}
        />
      )}
    </section>
  )
}
