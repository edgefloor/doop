import { useCallback, useState } from 'react'
import { brandApi } from '@/lib/brands'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Field } from '@/components/ui/field'
import { LinkIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalActions, ModalLede, ModalTitle } from '@/components/ui/modal'
import { Segmented, SegmentedItem } from '@/components/ui/segmented'
import type { BrandLink, BrandReview } from '../../../shared/brands'
import type { BrandApplication, ResourceChoice } from '../../../shared/tondoResources'
import { MAX_CANVAS_NAME } from '../../../shared/pages'
import { brandError, CanvasSelect, LoadError, useBrandData } from './BrandControls'

function useLink(id: string) {
  return useBrandData(useCallback(() => (id ? brandApi.link(id) : Promise.resolve(null)), [id]))
}

function LinkInfo({ link, versions }: { link: BrandLink; versions: ResourceChoice[] }) {
  const t = useT()
  const kit = versions.find((item) => item.id === link.kit.id && item.version === link.kit.version)
  return (
    <div className="flex items-center gap-2 text-body text-ink-soft">
      <LinkIcon className="shrink-0" />
      <span className="wrap-anywhere">
        {t('brands.currentLink', { name: kit?.name ?? link.kit.id, version: link.kit.version })}
      </span>
    </div>
  )
}

export function CanvasTarget({
  id,
  versions,
  onUpdate,
}: {
  id: string
  versions: ResourceChoice[]
  onUpdate: (kit: ResourceChoice) => void
}) {
  const t = useT()
  const target = useLink(id)
  const canvases = useBrandData(brandApi.canvases)
  const canvas = canvases.data?.find((item) => item.id === id)
  const link = target.data
  const latest = link && versions.find((item) => item.id === link.kit.id && item.version === link.latest)
  return (
    <Callout className="mb-5 flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="grid min-w-0 gap-1">
        <span className="wrap-anywhere font-medium">{t('brands.applyTo', { name: canvas?.name ?? id })}</span>
        {link && <LinkInfo link={link} versions={versions} />}
        {target.error && <LoadError error={target.error} retry={target.retry} />}
      </div>
      <div className="flex flex-wrap gap-2">
        {canvas && (
          <Button asChild size="sm">
            <a href={`/c/${encodeURIComponent(id)}`}>{t('brands.openCanvas')}</a>
          </Button>
        )}
        {latest && latest.version > link.kit.version && (
          <Button size="sm" variant="brand" onClick={() => onUpdate(latest)}>
            {t('brands.update', { version: latest.version })}
          </Button>
        )}
      </div>
    </Callout>
  )
}

type Review = BrandReview & { application: BrandApplication; canvasId: string; canvasName: string }

export function ApplyBrand({
  kit,
  versions,
  targetId,
  onClose,
}: {
  kit: ResourceChoice
  versions: ResourceChoice[]
  targetId: string
  onClose: () => void
}) {
  const t = useT()
  const canvases = useBrandData(brandApi.canvases)
  const [existing, setExisting] = useState(!!targetId)
  const [id, setId] = useState(targetId)
  const [name, setName] = useState(kit.name)
  const [mode, setMode] = useState<BrandApplication['mode']>()
  const [review, setReview] = useState<Review>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canvas = canvases.data?.find((item) => item.id === id)
  const target = useLink(existing ? id : '')
  const selectedMode = mode ?? (existing && target.data?.kit.id === kit.id ? 'linked' : 'copy')
  const valid = existing ? !!canvas && target.data !== undefined : !!name.trim()

  async function submit() {
    if (busy || !valid || review?.conflicts.length) return
    setBusy(true)
    setError('')
    const application: BrandApplication = { kit: { id: kit.id, version: kit.version }, mode: selectedMode }
    try {
      if (review) {
        await brandApi.apply(review.canvasId, review.application, review.reviewToken)
        navigate('/c/' + encodeURIComponent(review.canvasId))
      } else if (existing && canvas) {
        const result = await brandApi.review(canvas.id, application)
        setReview({ ...result, canvasId: canvas.id, canvasName: canvas.name, application })
      } else if (!existing) {
        const created = await brandApi.create(name.trim(), application)
        navigate('/c/' + encodeURIComponent(created.canvasId))
      }
    } catch (e) {
      // A stale or refused review must never be resubmitted.
      if (review) {
        setReview(undefined)
        target.retry()
      }
      setError(brandError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      onClose={() => {
        if (!busy) onClose()
      }}
      showClose={!busy}
      onOpenAutoFocus={(event) => event.preventDefault()}
    >
      <ModalTitle>{review ? t('brands.review') : t('brands.apply')}</ModalTitle>
      <ModalLede className="wrap-anywhere">
        {kit.name} · {t('brands.version', { number: kit.version })}
      </ModalLede>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="mt-5 grid min-w-0 gap-4">
          {review ? (
            <>
              <p className="text-copy font-medium wrap-anywhere">
                {review.canvasName} · {t(`brands.${review.application.mode}`)}
              </p>
              <div className="max-h-[30dvh] space-y-2 overflow-auto text-body wrap-anywhere">
                <h3 className="font-medium">{t('brands.changes')}</h3>
                {review.changes.length ? (
                  <ul className="list-disc space-y-1 pl-5 text-ink-soft">
                    {review.changes.map((change, i) => (
                      <li key={i}>{change}</li>
                    ))}
                  </ul>
                ) : (
                  <p>{t('brands.noChanges')}</p>
                )}
              </div>
              {!!review.conflicts.length && (
                <div>
                  <Callout tone="error" className="wrap-anywhere">
                    <h3 className="font-medium">{t('brands.conflicts')}</h3>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      {review.conflicts.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </Callout>
                  <p className="mt-3 text-copy text-ink-soft">{t('brands.resolveConflicts')}</p>
                  <Button asChild size="sm" className="mt-3">
                    <a href={`/c/${encodeURIComponent(review.canvasId)}`} target="_blank" rel="noreferrer">
                      {t('brands.openCanvas')}
                    </a>
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <Segmented
                className="w-fit max-w-full"
                value={existing ? 'existing' : 'new'}
                aria-label={t('brands.destination')}
                onValueChange={(value) => {
                  setExisting(value === 'existing')
                  setMode(undefined)
                  setError('')
                }}
              >
                <SegmentedItem className="phone:min-h-11" value="new">
                  {t('brands.newCanvas')}
                </SegmentedItem>
                <SegmentedItem className="phone:min-h-11" value="existing">
                  {t('brands.existingCanvas')}
                </SegmentedItem>
              </Segmented>
              {existing ? (
                <>
                  <CanvasSelect
                    canvases={canvases}
                    value={canvas?.id ?? ''}
                    onChange={(id) => {
                      setId(id)
                      setMode(undefined)
                      setError('')
                    }}
                  />
                  {target.data && <LinkInfo link={target.data} versions={versions} />}
                  {target.error && <LoadError error={target.error} retry={target.retry} />}
                </>
              ) : (
                <Field label={t('brands.canvasName')} labelVariant="form" htmlFor="brand-canvas-name">
                  <Input
                    required
                    id="brand-canvas-name"
                    value={name}
                    maxLength={MAX_CANVAS_NAME}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
              )}
              <div>
                <Segmented
                  className="w-fit max-w-full"
                  value={selectedMode}
                  aria-label={t('brands.mode')}
                  onValueChange={(value) => setMode(value === 'linked' ? 'linked' : 'copy')}
                >
                  <SegmentedItem className="phone:min-h-11" value="copy">
                    {t('brands.copy')}
                  </SegmentedItem>
                  <SegmentedItem className="phone:min-h-11" value="linked">
                    {t('brands.linked')}
                  </SegmentedItem>
                </Segmented>
                <p className="mt-2 text-body text-ink-soft">
                  {selectedMode === 'linked' ? t('brands.linkedHint') : t('brands.copyHint')}
                </p>
              </div>
            </>
          )}
          {error && (
            <Callout role="alert" tone="error" className="wrap-anywhere">
              {error}
            </Callout>
          )}
        </fieldset>
        <ModalActions>
          <Button
            className="phone:min-h-11"
            disabled={busy}
            onClick={() => (review ? setReview(undefined) : onClose())}
          >
            {review ? t('common.back') : t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            className="whitespace-normal phone:min-h-11"
            disabled={busy || !valid || !!review?.conflicts.length}
          >
            {busy
              ? t('common.loading')
              : review
                ? t('brands.apply')
                : existing
                  ? t('brands.review')
                  : t('brands.createCanvas')}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  )
}
