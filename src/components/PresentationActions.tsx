import { useState } from 'react'
import { useT } from '@/lib/i18n'
import { trackExport } from '../lib/exportEvents'
import { presentationPath } from '../lib/presentation'
import type { Frame } from '../../shared/types'
import { ImportStepFooter } from './ImportSources'
import { Button } from './ui/button'
import { CheckIcon, LinkIcon, PlayIcon } from './ui/icons'
import { Input } from './ui/input'

/** One URL for both actions. A new selection remounts the controls so an old
 *  clipboard result can never confirm a different set or order of slides. */
export function PresentationActions({ frames, onBack }: { frames: Frame[]; onBack: () => void }) {
  const path =
    frames[0] &&
    presentationPath(
      frames[0].canvasId,
      frames.map((frame) => frame.id),
    )
  return <LinkActions key={path} path={path} count={frames.length} onBack={onBack} />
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
              title={t('panels.protoNewTab')}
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
