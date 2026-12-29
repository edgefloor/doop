import { useEffect, useEffectEvent, useState } from 'react'
import type { TemplatePublish, TemplateSource } from '../../../shared/tondoTemplates'
import { useT } from '../../lib/i18n'
import { templateSource } from '../../lib/tondoTemplates'
import { Button } from '../ui/button'
import { readCover } from './CoverUpload'
import { TemplateSelection } from './TemplateSelection'

type Props = {
  canvasId: string
  workspaceId: string | null
  busy: boolean
  onBusy: (busy: boolean) => void
  selection: TemplatePublish['selection']
  onChange: (selection: TemplatePublish['selection']) => void
  onCover: (dataUrl: string, frameId: string) => void
}

export function TemplateContents({ canvasId, workspaceId, busy, onBusy, selection, onChange, onCover }: Props) {
  const t = useT()
  const [source, setSource] = useState<TemplateSource | null>()
  const [attempt, setAttempt] = useState(0)
  const [rendering, setRendering] = useState<string>()
  const [failed, setFailed] = useState(false)
  // Freeze the IDs shown to the publisher. A collaborator can add a new
  // frame while the dialog is open, and it must not be published unseen.
  const sourceLoaded = useEffectEvent((data: TemplateSource) => {
    setSource(data)
    onChange({
      pageIds: data.pages.map((page) => page.id),
      frameIds: data.frames.map((frame) => frame.id),
      wholeCanvas: true,
    })
  })
  useEffect(() => {
    let live = true
    templateSource(canvasId, workspaceId).then(
      (data) => {
        if (live) sourceLoaded(data)
      },
      () => {
        if (live) setSource(null)
      },
    )
    return () => {
      live = false
    }
  }, [canvasId, workspaceId, attempt])

  if (source === undefined) return <p role="status">{t('common.loading')}</p>
  if (!source)
    return (
      <div role="alert" className="flex items-center justify-between gap-2 text-body text-accent-ink">
        {t('templates.contentsFailed')}
        <Button
          size="sm"
          onClick={() => {
            setSource(undefined)
            setAttempt(attempt + 1)
          }}
        >
          {t('common.retry')}
        </Button>
      </div>
    )

  const partial = selection && selection.frameIds.length > 0 && !selection.wholeCanvas

  async function renderCover(frameId: string) {
    setFailed(false)
    onBusy(true)
    setRendering(frameId)
    try {
      // Only a raster leaves the publisher. Never put a live /i/ URL in the catalog.
      const res = await fetch(`/i/${encodeURIComponent(frameId)}.jpg?preview&download`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      onCover(await readCover(await res.blob()), frameId)
    } catch {
      setFailed(true)
    } finally {
      onBusy(false)
      setRendering(undefined)
    }
  }

  return (
    <div className="min-w-0">
      {selection && (
        <TemplateSelection
          source={source}
          selection={selection}
          onChange={({ pageIds, frameIds }) => {
            const all = pageIds.length === source.pages.length && frameIds.length === source.frames.length
            onChange(all ? { pageIds, frameIds, wholeCanvas: true } : { pageIds, frameIds })
          }}
          busy={busy}
          rendering={rendering}
          onRenderCover={(frameId) => void renderCover(frameId)}
        />
      )}
      <p className="mt-1.5 text-label text-ink-soft">
        {t(partial ? 'templates.partialHint' : 'templates.contentsHint')}
      </p>
      {failed && (
        <p role="alert" className="text-body text-accent-ink">
          {t('templates.coverFailed')}
        </p>
      )}
    </div>
  )
}
