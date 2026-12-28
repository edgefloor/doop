import { useCallback, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Modal, ModalActions, ModalLede, ModalTitle } from '@/components/ui/modal'
import { brandApi } from '@/lib/brands'
import { useT, type Translate } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { cn } from '@/lib/utils'
import type { BrandDecisions, BrandEffect, BrandReview } from '../../../shared/brands'
import type { BrandApplication, ResourceChoice } from '../../../shared/tondoResources'
import { BrandArtwork, useBrandArtwork } from './BrandArtwork'
import { brandError, LoadError, useBrandData } from './BrandControls'
import { BrandTokenDiff } from './BrandTokenDiff'

function effectLabel(t: Translate, effect: BrandEffect) {
  switch (effect.kind) {
    case 'link':
      return t('brands.pinVersion')
    case 'detach':
      return t('brands.detach')
    case 'guide':
      return [
        t('brands.guidelines'),
        effect.logos && t('brands.logos') + ' · ' + effect.logos,
        effect.assets && t('brands.assets') + ' · ' + effect.assets,
      ]
        .filter(Boolean)
        .join('  /  ')
    default:
      return t(`brands.${effect.kind}`, { name: effect.name })
  }
}

type Props = {
  kit: ResourceChoice
  canvas: { id: string; name: string }
  mode: BrandApplication['mode']
  onClose: () => void
  onBack?: () => void
}

export function ReviewBrand({ kit, canvas, mode, onClose, onBack }: Props) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const { id, version } = kit
  const application = useMemo(() => ({ kit: { id, version }, mode }), [id, version, mode])
  const review = useBrandData(useCallback(() => brandApi.review(canvas.id, application), [canvas.id, application]))
  const artwork = useBrandArtwork(canvas.id, review.data?.tokenChanges)
  const art = artwork.expanded
  const previous = review.data?.previous
  const from = mode === 'linked' && previous?.id === id && previous.version !== version ? previous.version : null
  return (
    <Modal
      onClose={() => {
        if (!busy) onClose()
      }}
      showClose={!busy}
      className={cn(
        'flex flex-col max-md:p-4',
        art &&
          'h-[min(740px,calc(var(--app-height)-24px))] max-w-[min(1060px,calc(100vw-24px))] sm:max-h-[calc(var(--app-height)-24px)]',
      )}
    >
      <ModalTitle className="shrink-0 truncate text-heading font-semibold tracking-tight" title={canvas.name}>
        {canvas.name}
      </ModalTitle>
      <ModalLede
        className="mb-4 sm:max-md:landscape:mb-2 flex min-w-0 shrink-0 items-center gap-1.5 pr-2 text-body"
        title={kit.name}
      >
        <span className="truncate">{kit.name}</span>
        <span className="shrink-0">
          · {from ? t('brands.version', { number: from }) + ' → ' + version : t('brands.version', { number: version })}{' '}
          · {t(`brands.${mode}`)}
        </span>
      </ModalLede>
      {review.data ? (
        <ReviewContents
          initial={review.data}
          artwork={artwork}
          application={application}
          canvasId={canvas.id}
          busy={busy}
          setBusy={setBusy}
          onBack={onBack}
          onClose={onClose}
          refresh={review.retry}
        />
      ) : review.error ? (
        <>
          <LoadError error={review.error} retry={review.retry} />
          {onBack && (
            <ModalActions>
              <Button onClick={onBack}>{t('common.back')}</Button>
            </ModalActions>
          )}
        </>
      ) : (
        <p role="status" className="text-body text-ink-soft">
          {t('common.loading')}
        </p>
      )}
    </Modal>
  )
}

function ReviewContents({
  initial,
  artwork,
  application,
  canvasId,
  busy,
  setBusy,
  onBack,
  onClose,
  refresh,
}: Pick<Props, 'onClose' | 'onBack'> & {
  initial: BrandReview
  artwork: ReturnType<typeof useBrandArtwork>
  application: BrandApplication
  canvasId: string
  busy: boolean
  setBusy: (busy: boolean) => void
  refresh: () => void
}) {
  const t = useT()
  const local = initial.tokenChanges.filter((c) => c.local)
  const automatic = initial.tokenChanges.filter((c) => !c.local)
  const [decisions, setDecisions] = useState<BrandDecisions>(() =>
    Object.fromEntries(local.map(({ name }) => [name, 'keep'] as const)),
  )
  const [failure, setFailure] = useState('')
  const replaces = Object.values(decisions).filter((value) => value === 'replace').length

  // Keep the inspected artwork and token rows stable as choices change. Only
  // a review of this exact set of choices on the same canvas state may apply.
  const check = useBrandData(
    useCallback(async () => {
      if (!Object.keys(decisions).length) return initial
      return brandApi.review(canvasId, application, decisions)
    }, [canvasId, application, initial, decisions]),
  )
  const plan = check.data
  const error =
    failure || check.error || (artwork.stale || (plan && plan.basis !== initial.basis) ? t('brands.artworkStale') : '')
  const conflicts = (plan ?? initial).otherConflicts
  const art = artwork.expanded
  const ready = plan && !plan.conflicts.length && !busy && !error && !artwork.loading
  async function apply() {
    if (!ready || !plan) return
    setBusy(true)
    try {
      await brandApi.apply(canvasId, application, plan.reviewToken, decisions)
      navigate('/c/' + encodeURIComponent(canvasId))
    } catch (e) {
      setFailure(brandError(e))
      setBusy(false)
    }
  }

  return (
    <>
      <div
        className={cn(
          'min-h-0 overflow-y-auto',
          art &&
            'grid flex-1 gap-4 max-md:grid-rows-[clamp(210px,38dvh,350px)_minmax(144px,1fr)] sm:max-md:landscape:grid-cols-2 sm:max-md:landscape:grid-rows-1 md:grid-cols-[minmax(0,1.52fr)_minmax(340px,1fr)] md:gap-6',
        )}
      >
        {!!initial.tokenChanges.length && !artwork.stale && (
          <div className={cn('flex min-h-0 min-w-0 flex-col', !art && 'mb-4')}>
            <BrandArtwork artwork={artwork} changes={initial.tokenChanges} decisions={decisions} />
          </div>
        )}
        <div className="min-h-0 min-w-0 space-y-4 overflow-auto overscroll-contain px-1 pb-1 max-md:space-y-2 text-body wrap-anywhere">
          {!!conflicts.length && (
            <Callout tone="error" role="alert">
              <h3 className="font-medium">{t('brands.conflicts')}</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {conflicts.map((item, i) => (
                  <li key={i}>
                    {'name' in item ? t(`brands.${item.kind}`, { name: item.name }) : t(`brands.${item.kind}`)}
                  </li>
                ))}
              </ul>
              {conflicts.some((conflict) => conflict.kind !== 'aliasConflict') && (
                <p className="mt-2 text-ink-soft">{t('brands.resolveConflicts')}</p>
              )}
              <Button asChild size="sm" className="mt-3">
                <a href={`/c/${encodeURIComponent(canvasId)}`} target="_blank" rel="noreferrer">
                  {t('brands.openCanvas')}
                </a>
              </Button>
            </Callout>
          )}
          {!!local.length && (
            <fieldset disabled={busy || !!error} className="min-w-0">
              <legend className="text-copy font-semibold">{t('brands.localEdits')}</legend>
              <p className="mt-1 text-ink-soft">{t('brands.localHint')}</p>
              <ul className="divide-y divide-line-soft">
                {local.map((change) => (
                  <BrandTokenDiff
                    key={change.name}
                    change={change}
                    decision={decisions[change.name]}
                    choose={(value) => setDecisions({ ...decisions, [change.name]: value })}
                  />
                ))}
              </ul>
            </fieldset>
          )}
          {!!automatic.length && (
            <section>
              <h3 className="text-copy font-semibold">{t('brands.tokenUpdates')}</h3>
              <ul className="divide-y divide-line-soft">
                {automatic.map((change) => (
                  <BrandTokenDiff key={change.name} change={change} />
                ))}
              </ul>
            </section>
          )}
          {!!initial.otherChanges.length && (
            <section>
              <h3 className="text-copy font-semibold">
                {t(initial.tokenChanges.length ? 'brands.otherUpdates' : 'brands.changes')}
              </h3>
              <ul className="mt-2 space-y-1 text-ink-soft">
                {initial.otherChanges.map((item, i) => (
                  <li key={i}>{effectLabel(t, item)}</li>
                ))}
              </ul>
            </section>
          )}
          {!initial.changes.length && <p>{t('brands.noChanges')}</p>}
        </div>
      </div>
      {error && (
        <Callout role="alert" tone="error" className="mt-3 wrap-anywhere">
          {error}
        </Callout>
      )}
      <div className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 sm:max-md:landscape:mt-2 sm:max-md:landscape:pt-2">
        {!!local.length && !error && (
          <span role="status" className="text-label text-ink-soft">
            {replaces ? t('brands.replaced', { count: replaces }) : t('brands.kept', { count: local.length })}
          </span>
        )}
        <ModalActions className="mt-0 ml-auto max-xs:w-full">
          <Button className="max-md:min-h-11" disabled={busy} onClick={onBack ?? onClose}>
            {t(onBack ? 'common.back' : 'common.cancel')}
          </Button>
          {error || conflicts.length ? (
            <Button variant="primary" className="whitespace-normal max-md:min-h-11" onClick={refresh}>
              {t('brands.reviewAgain')}
            </Button>
          ) : (
            <Button
              variant="primary"
              className="whitespace-normal max-md:min-h-11"
              disabled={!ready}
              onClick={() => void apply()}
            >
              {busy
                ? t('common.loading')
                : application.mode === 'linked'
                  ? t('brands.applyVersion', { version: application.kit.version })
                  : t('brands.apply')}
            </Button>
          )}
        </ModalActions>
      </div>
    </>
  )
}
