import { useId, useState } from 'react'
import { useT } from '@/lib/i18n'
import { trackExport } from '../lib/exportEvents'
import { presentationPath } from '../lib/presentation'
import type { Frame } from '../../shared/types'
import { ImportStepFooter } from './ImportSources'
import { Button } from './ui/button'
import { CheckIcon, LinkIcon, PlayIcon } from './ui/icons'
import { FrameThumb } from './FramePreview'
import { SlideChoices } from './SlideChoices'
import { DropdownMenu, DropdownMenuCaption, DropdownMenuContent, DropdownMenuTrigger } from './ui/dropdown-menu'
import { MenuButton } from './ui/menu-button'
import { Input } from './ui/input'

/** One URL for both actions. A new selection remounts the controls so an old
 *  clipboard result can never confirm a different set or order of slides. */
export function PresentationActions({
  frames,
  openingId,
  onOpenAt,
  onBack,
}: {
  frames: Frame[]
  openingId?: string
  onOpenAt: (id: string) => void
  onBack: () => void
}) {
  const t = useT()
  const labelId = useId()
  const valueId = useId()
  const ids = frames.map((frame) => frame.id)
  const start = openingId ? Math.max(0, ids.indexOf(openingId)) : 0
  const opening = frames[start]
  const path = opening && presentationPath(opening.canvasId, ids, opening.id)
  return (
    <div>
      {opening && frames.length > 1 && (
        <div className="mt-3 flex items-center gap-3 px-0.5 text-label text-ink-soft">
          <span id={labelId} className="shrink-0">
            {t('panels.presentationStart')}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <MenuButton aria-labelledby={`${labelId} ${valueId}`} className="h-9 min-w-0 flex-1 gap-2 phone:h-11">
                <FrameThumb
                  frameId={opening.id}
                  revision={opening.updatedAt}
                  size="xs"
                  fit
                  unavailable={null}
                  className="grid-cols-1 grid-rows-1"
                />
                <span id={valueId} className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="shrink-0 tabular-nums">{start + 1}</span>
                  <span className="flex-1 truncate text-left font-medium text-ink">
                    {opening.name || t('panels.exportUntitled')}
                  </span>
                </span>
              </MenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))]"
            >
              <DropdownMenuCaption>{t('panels.presentationStart')}</DropdownMenuCaption>
              <SlideChoices slides={frames} ids={ids} current={opening.id} onPick={onOpenAt} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      <LinkActions key={path} path={path} count={frames.length} onBack={onBack} />
    </div>
  )
}

function LinkActions({ path, count, onBack }: { path?: string; count: number; onBack: () => void }) {
  const t = useT()
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  const url = path ? new URL(path, location.origin).href : ''
  async function copy() {
    setStatus('copying')
    try {
      await navigator.clipboard.writeText(url)
      setStatus('copied')
      trackExport('presentation', count, 'export_modal')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div>
      {status === 'failed' && (
        <label className="mt-2 grid gap-1 text-label text-ink-soft">
          <span role="alert">{t('panels.presentationCopyFailed')}</span>
          <Input readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
      <ImportStepFooter onBack={onBack}>
        {path && (
          <Button asChild variant="bare" className="px-2">
            <a
              href={path}
              target="_blank"
              rel="noopener"
              title={t('panels.presentationPreviewTab')}
              aria-label={t('panels.presentationPreview')}
            >
              <PlayIcon />
              <span className="max-sm:sr-only">{t('panels.presentationPreview')}</span>
            </a>
          </Button>
        )}
        <Button
          variant="primary"
          disabled={!url || status === 'copying'}
          onClick={() => void copy()}
          className="min-w-0 shrink whitespace-normal max-xs:px-2"
        >
          {status === 'copied' ? <CheckIcon /> : <LinkIcon />}
          <span aria-live="polite">{status === 'copied' ? t('common.copied') : t('panels.shareCopyLink')}</span>
        </Button>
      </ImportStepFooter>
    </div>
  )
}
