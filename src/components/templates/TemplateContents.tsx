import { useEffect, useEffectEvent, useState } from 'react'
import type { TemplatePublish, TemplateSource } from '../../../shared/tondoTemplates'
import { useT } from '../../lib/i18n'
import { templateSource } from '../../lib/tondoTemplates'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { IconButton } from '../ui/icon-button'
import { readCover } from './CoverUpload'
import { ImageIcon } from '../ui/icons'

type Props = {
  canvasId: string
  workspaceId: string | null
  busy: boolean
  onBusy: (busy: boolean) => void
  selection: TemplatePublish['selection']
  onChange: (selection: TemplatePublish['selection']) => void
  onCover: (dataUrl: string) => void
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
    onChange({ pageIds: data.pages.map((page) => page.id), frameIds: data.frames.map((frame) => frame.id) })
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
  const pages = new Set(selection?.pageIds ?? source.pages.map((page) => page.id))
  const frames = new Set(selection?.frameIds ?? source.frames.map((frame) => frame.id))
  const groups = new Map<string, TemplateSource['frames']>()
  for (const frame of source.frames) {
    const group = groups.get(frame.pageId)
    if (group) group.push(frame)
    else groups.set(frame.pageId, [frame])
  }

  function togglePage(pageId: string, include: boolean) {
    if (include) pages.add(pageId)
    else pages.delete(pageId)
    for (const frame of groups.get(pageId) ?? []) {
      if (include) frames.add(frame.id)
      else frames.delete(frame.id)
    }
    onChange({ pageIds: [...pages], frameIds: [...frames] })
  }

  function toggleFrame(frame: TemplateSource['frames'][number], include: boolean) {
    if (include) {
      pages.add(frame.pageId)
      frames.add(frame.id)
    } else frames.delete(frame.id)
    onChange({ pageIds: [...pages], frameIds: [...frames] })
  }

  async function renderCover(frameId: string) {
    setFailed(false)
    onBusy(true)
    setRendering(frameId)
    try {
      // Only a raster leaves the publisher. Never put a live /i/ URL in the catalog.
      const res = await fetch(`/i/${encodeURIComponent(frameId)}.jpg?preview&download`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      onCover(await readCover(await res.blob()))
    } catch {
      setFailed(true)
    } finally {
      onBusy(false)
      setRendering(undefined)
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0">
      <legend className="mb-1.5 text-label font-medium text-ink-soft">
        {t('templates.templateContents', { pages: pages.size, frames: frames.size })}
      </legend>
      <div className="max-h-48 overflow-y-auto overscroll-contain rounded-control bg-sub p-2 text-body">
        {source.pages.map((page) => (
          <div key={page.id}>
            <label className="relative flex min-h-9 cursor-pointer items-center gap-2 px-1 font-medium">
              <Checkbox checked={pages.has(page.id)} onChange={(e) => togglePage(page.id, e.target.checked)} />
              <span className="truncate">{page.name}</span>
            </label>
            {groups.get(page.id)?.map((frame) => (
              <div key={frame.id} className="flex items-center gap-2 pl-6">
                <label className="relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <Checkbox checked={frames.has(frame.id)} onChange={(e) => toggleFrame(frame, e.target.checked)} />
                  <span className="truncate">{frame.name}</span>
                </label>
                {rendering === frame.id ? (
                  <span role="status">{t('common.loading')}</span>
                ) : (
                  <IconButton
                    aria-label={t('templates.useCover', { name: frame.name })}
                    disabled={!frames.has(frame.id)}
                    onClick={() => void renderCover(frame.id)}
                  >
                    <ImageIcon />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="mt-1.5 text-label text-ink-soft">{t('templates.contentsHint')}</p>
      {failed && (
        <p role="alert" className="text-body text-accent-ink">
          {t('templates.coverFailed')}
        </p>
      )}
    </fieldset>
  )
}
