import { useEffect, useState } from 'react'
import { useChecklist } from '../hooks/use-checklist'
import { api, ApiError, type LibraryUpdatePreview, type LibraryUpdateReport } from '../lib/api'
import { trackComponentInteraction } from '../lib/componentEvents'
import { useT } from '../lib/i18n'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Disclosure } from './ui/collapsible'
import { AlertIcon, BookOpenIcon, CheckIcon, LockIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { SelectionBar, SelectionBarAction } from './ui/selection-bar'

type Step =
  | { kind: 'loading' | 'unavailable' | 'forbidden' | 'uncertain' }
  | { kind: 'review' | 'updating'; preview: LibraryUpdatePreview }
  | { kind: 'result'; report: LibraryUpdateReport; requested: number }

/** A review belongs to one library. Re-read before any retry, keeping the user's
 * exclusions and leaving newly discovered canvases unchecked. */
export function UpdateEverywhereDialog({ canvasId, onClose }: { canvasId: string; onClose: () => void }) {
  const t = useT()
  const [step, setStep] = useState<Step>({ kind: 'loading' })
  const [prior, setPrior] = useState<ReadonlySet<string>>()
  const loading = step.kind === 'loading'
  const busy = step.kind === 'updating'

  useEffect(() => {
    if (!loading) return
    let live = true
    api.previewLibraryUpdate(canvasId).then(
      (preview) => {
        if (live) setStep({ kind: 'review', preview })
      },
      (error) => {
        if (live) setStep({ kind: error instanceof ApiError && error.status === 403 ? 'forbidden' : 'unavailable' })
      },
    )
    return () => {
      live = false
    }
  }, [canvasId, loading])

  const retry = () => {
    setStep({ kind: 'loading' })
    if (step.kind === 'result') {
      setPrior(new Set(step.report.skipped.flatMap((entry) => entry.canvas_id ?? [])))
    }
  }

  const update = async (selected: ReadonlySet<string>) => {
    if (step.kind !== 'review') return
    const reviewed = step.preview.consumers
      .filter((entry) => entry.editable && selected.has(entry.canvas_id))
      .map(({ canvas_id, revision }) => ({ canvas_id, revision }))
    if (!reviewed.length) return
    setPrior(selected)
    trackComponentInteraction('update_everywhere')
    setStep({ kind: 'updating', preview: step.preview })
    try {
      const report = await api.updateLibraryEverywhere(canvasId, reviewed)
      setStep({ kind: 'result', report, requested: reviewed.length })
    } catch {
      /* A request can lose its response after some canvases have committed. */
      setStep({ kind: 'uncertain' })
    }
  }

  return (
    <Modal onClose={() => !busy && onClose()} showClose={!busy} data-library-review>
      <ModalTitle>{t('components.libraryEverywhere')}</ModalTitle>
      {step.kind === 'review' || step.kind === 'updating' ? (
        <Review
          preview={step.preview}
          initial={prior}
          busy={busy}
          onClose={onClose}
          onUpdate={(selected) => void update(selected)}
        />
      ) : step.kind === 'result' ? (
        <Result requested={step.requested} report={step.report} onClose={onClose} onRetry={retry} />
      ) : (
        <>
          <ModalLede role="status">
            {step.kind === 'loading'
              ? t('common.loading')
              : step.kind === 'uncertain'
                ? t('components.libraryEverywhereUncertain')
                : step.kind === 'forbidden'
                  ? t('components.libraryEverywhereForbidden')
                  : t('components.libraryEverywhereUnavailable')}
          </ModalLede>
          <ModalActions>
            <Button onClick={onClose}>{t('common.close')}</Button>
            {(step.kind === 'unavailable' || step.kind === 'uncertain') && (
              <Button variant="primary" onClick={retry}>
                {step.kind === 'uncertain' ? t('components.libraryEverywhereRetry') : t('common.retry')}
              </Button>
            )}
          </ModalActions>
        </>
      )}
    </Modal>
  )
}

const rows =
  'max-h-[42dvh] divide-y divide-line-soft overflow-y-auto overscroll-contain rounded-card border border-line-soft [overflow-wrap:anywhere]'

function Review({
  preview,
  initial,
  busy,
  onUpdate,
  onClose,
}: {
  preview: LibraryUpdatePreview
  initial?: ReadonlySet<string>
  busy: boolean
  onUpdate: (selected: ReadonlySet<string>) => void
  onClose: () => void
}) {
  const t = useT()
  const eligible = preview.consumers.filter((entry) => entry.editable).map((entry) => entry.canvas_id)
  const pick = useChecklist(eligible, { initial: () => eligible.filter((id) => !initial || initial.has(id)) })
  const all = pick.selected.size === eligible.length
  return (
    <>
      <ModalLede>
        <span className="mt-2 mb-3 flex items-center gap-1.5 text-body font-medium [overflow-wrap:anywhere]">
          <BookOpenIcon className="shrink-0" size="rail" aria-hidden />
          {preview.library.canvas_name}
        </span>
        {!preview.consumers.length
          ? t('components.libraryEverywhereNone')
          : !eligible.length
            ? t('components.libraryEverywhereReadOnly')
            : t('components.libraryEverywhereBody')}
      </ModalLede>
      {eligible.length > 0 && (
        <SelectionBar
          className="mt-3 pb-1"
          count={pick.selected.size}
          total={eligible.length}
          actions={
            <SelectionBarAction disabled={busy} onClick={() => pick.set(all ? [] : eligible)}>
              {all ? t('canvas.clear') : t('canvas.selectAll')}
            </SelectionBarAction>
          }
        />
      )}
      {preview.consumers.length > 0 && (
        <ul className={eligible.length ? rows : `mt-3 ${rows}`}>
          {preview.consumers.map((entry) => (
            <li key={entry.canvas_id}>
              <label
                className={`relative flex items-center gap-3 px-3 py-2.5 ${entry.editable && !busy ? 'cursor-pointer hover:bg-sub' : ''}`}
              >
                {entry.editable ? (
                  <Checkbox disabled={busy} {...pick.checkbox(entry.canvas_id)} />
                ) : (
                  <LockIcon aria-hidden className="mx-0.5 shrink-0 text-ink-soft" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-copy font-medium">{entry.canvas_name}</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-label text-ink-soft">
                    {entry.components.map(({ name, from, to }) => (
                      <span key={name}>
                        {name}{' '}
                        <span className="whitespace-nowrap text-caption tabular-nums">
                          {t('components.libraryEverywhereVersions', { from, to })}
                        </span>
                      </span>
                    ))}
                  </span>
                </span>
                {!entry.editable && <span className="text-label text-ink-soft">{t('canvas.viewOnly')}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
      <ModalActions className="mt-4">
        <Button disabled={busy} onClick={onClose}>
          {eligible.length ? t('common.cancel') : t('common.close')}
        </Button>
        {eligible.length > 0 && (
          <Button
            variant="primary"
            className="whitespace-normal"
            disabled={busy || !pick.selected.size}
            onClick={() => onUpdate(pick.selected)}
          >
            {busy
              ? t('components.libraryUpdating')
              : t('components.libraryEverywhereApply', { count: pick.selected.size })}
          </Button>
        )}
      </ModalActions>
    </>
  )
}

function Result({
  requested,
  report,
  onClose,
  onRetry,
}: {
  requested: number
  report: LibraryUpdateReport
  onClose: () => void
  onRetry: () => void
}) {
  const t = useT()
  // One canvas can have both committed changes and a refusal on the next component.
  const updates = new Map(report.canvases.map((entry) => [entry.canvas_id, entry]))
  const problems = new Set(report.skipped.map((entry) => entry.canvas_id))
  const results = [
    ...report.skipped.map((issue) => ({ issue, update: issue.canvas_id ? updates.get(issue.canvas_id) : undefined })),
    ...report.canvases
      .filter((entry) => !problems.has(entry.canvas_id))
      .map((update) => ({ update, issue: undefined })),
  ]
  // Results may be withheld when read access is revoked during an update.
  const unconfirmed = results.length < requested
  const issues = {
    changed: t('components.libraryEverywhereChanged'),
    failed: t('components.libraryEverywhereFailed'),
    no_edit_access: t('components.libraryEverywhereNoAccess'),
    not_reached: t('components.libraryEverywhereNotReached'),
  }
  return (
    <>
      <ModalLede role="status">
        {unconfirmed
          ? t('components.libraryEverywhereUncertain')
          : report.skipped.length
            ? t('components.libraryEverywhereIncomplete')
            : t('components.libraryEverywhereDone', { count: report.canvases.length })}
      </ModalLede>
      <ul className={`mt-4 ${rows} empty:hidden`}>
        {results.map(({ issue, update }, index) => (
          <li key={issue?.canvas_id ?? update?.canvas_id ?? index} className="flex items-start gap-2.5 px-3 py-2.5">
            {issue ? (
              <AlertIcon aria-hidden className="mt-0.5 shrink-0 text-warning-ink" />
            ) : (
              <CheckIcon aria-hidden className="mt-0.5 shrink-0 text-success-ink" />
            )}
            <div className="min-w-0 text-body text-ink-soft">
              <div className="text-copy font-medium text-ink">{issue?.canvas_name ?? update?.canvas_name}</div>
              {update && (
                <div>
                  {t('components.libraryEverywhereUpdated', { names: update.updated.join(', ') })} ·{' '}
                  <span className="inline-block">
                    {t('components.libraryEverywhereFrames', { count: update.frames_changed })}
                  </span>
                </div>
              )}
              {issue && <div>{issues[issue.reason]}</div>}
              {issue?.reason === 'failed' && issue.canvas_id && issue.message && (
                <Disclosure className="mt-1 text-label" label={t('common.details')}>
                  {issue.message}
                </Disclosure>
              )}
            </div>
          </li>
        ))}
      </ul>
      <ModalActions className="mt-4">
        <Button onClick={onClose}>{t('common.close')}</Button>
        {(unconfirmed || report.skipped.length > 0) && (
          <Button variant="primary" onClick={onRetry}>
            {t('components.libraryEverywhereRetry')}
          </Button>
        )}
      </ModalActions>
    </>
  )
}
