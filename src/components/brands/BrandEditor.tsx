import { useEffect, useState } from 'react'
import { brandApi } from '@/lib/brands'
import { useT } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardBody } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/alert-dialog'
import { DashHeader, DashContent, DashTitle } from '@/components/ui/dash'
import { Field } from '@/components/ui/field'
import { ArrowLeftIcon, CopyIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tile } from '@/components/ui/tile'
import type { BrandSave, BrandSnapshot } from '../../../shared/brands'
import type { ResourceChoice, ResourceVersion } from '../../../shared/tondoResources'
import { brandError, LoadError, useBrandData, type WorkspaceAssets } from './BrandControls'
import { BrandFields } from './BrandFields'
import { BrandPreview } from './BrandPreview'

export function BrandEditor({
  initial,
  assets,
  versions,
  saved,
  onSave,
  onApply,
  onOpen,
  onBack,
}: {
  initial: BrandSave
  assets: ReturnType<typeof useBrandData<WorkspaceAssets>>
  versions: ResourceChoice[]
  saved: boolean
  onSave: (kit: BrandSnapshot) => void
  onApply: (kit: ResourceChoice) => void
  onOpen: (kit: ResourceVersion) => void
  onBack: () => void
}) {
  const t = useT()
  const permissions = useBrandData(brandApi.permissions)
  const [draft, setDraft] = useState(initial)
  const [uploads, setUploads] = useState<WorkspaceAssets>([])
  const available = [
    ...uploads,
    ...(assets.data ?? []).filter((asset) => !uploads.some((upload) => upload.id === asset.id)),
  ]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const { base, name, visibility, content } = draft
  const history = versions.filter((item) => item.id === base?.id).sort((a, b) => b.version - a.version)
  const selected = history.find((item) => item.version === base?.version)
  const readOnly =
    !!base && (history[0]?.version !== base.version || (visibility !== 'personal' && !permissions.data?.[visibility]))
  const dirty = draft !== initial
  const proposal = !initial.base && !!initial.name

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function leave(action: () => void) {
    if (dirty) setDiscard(() => action)
    else action()
  }

  async function save() {
    if (busy || readOnly) return
    setBusy(true)
    setError('')
    try {
      onSave(await brandApi.save(draft))
    } catch (e) {
      setError(brandError(e))
      setBusy(false)
    }
  }

  return (
    <>
      <DashHeader variant="bare">
        <Button size="bar" className="phone:min-h-11" variant="bare" onClick={() => leave(onBack)} disabled={busy}>
          <ArrowLeftIcon />
          {t('brands.title')}
        </Button>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {selected && !dirty && (
            <Button size="bar" className="phone:min-h-11" variant="primary" onClick={() => onApply(selected)}>
              {t('brands.apply')}
            </Button>
          )}
          {!readOnly && (!base || dirty) && (
            <Button
              size="bar"
              className="phone:min-h-11"
              variant="primary"
              type="submit"
              form="brand-editor"
              disabled={busy}
            >
              {busy ? t('common.loading') : base ? t('brands.saveVersion') : t('brands.saveKit')}
            </Button>
          )}
        </div>
      </DashHeader>
      {error && (
        <Callout role="alert" tone="error" className="mx-4 mb-2 max-h-24 overflow-auto wrap-anywhere md:mx-6">
          {error}
        </Callout>
      )}
      <DashContent className="pt-2 md:pt-3">
        <div className="mx-auto max-w-[1080px]">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <DashTitle className="min-w-0 truncate font-semibold tracking-tight md:text-workspace">
              {base ? initial.name : t('brands.newKit')}
            </DashTitle>
            {base && (
              <Select
                value={String(base.version)}
                disabled={busy}
                onValueChange={(version) => leave(() => onOpen({ id: base.id, version: Number(version) }))}
              >
                <SelectTrigger className="phone:h-11" aria-label={t('brands.versions')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {history.map((item, index) => (
                    <SelectItem key={item.version} value={String(item.version)}>
                      {t('brands.version', { number: item.version })}
                      {!index && ' · ' + t('brands.latest')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(250px,32%)]">
            <aside className="grid min-w-0 gap-3 lg:sticky lg:top-0 lg:col-start-2 lg:row-start-1">
              <Tile tone="solid" className="max-lg:[&>[data-slot=tile-cover]]:max-h-52">
                <BrandPreview name={name} content={content} assets={available} base={initial.base} />
              </Tile>
              {proposal && <Callout>{t('brands.proposal')}</Callout>}
              {readOnly && <Callout>{t('brands.readOnly')}</Callout>}
              {saved && base && !dirty && (
                <Callout tone="success" role="status">
                  {t('brands.saved', { version: base.version })}
                </Callout>
              )}
              {base && dirty && <Callout>{t('brands.unsaved')}</Callout>}
              {base && (
                <Button
                  className="whitespace-normal phone:min-h-11"
                  disabled={busy}
                  onClick={() =>
                    setDraft({ name: t('brands.copyName', { name }).slice(0, 80), visibility: 'personal', content })
                  }
                >
                  <CopyIcon />
                  {t('brands.duplicate')}
                </Button>
              )}
              {permissions.error && <LoadError error={permissions.error} retry={permissions.retry} />}
              {assets.error && <LoadError error={assets.error} retry={assets.retry} />}
            </aside>
            <form
              id="brand-editor"
              className="min-w-0"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <fieldset disabled={busy || readOnly} className="grid min-w-0 gap-4">
                <Card>
                  <CardBody className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <Field label={t('brands.name')} labelVariant="form" htmlFor="brand-name">
                      <Input
                        required
                        maxLength={80}
                        id="brand-name"
                        className="max-md:h-11"
                        value={name}
                        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      />
                    </Field>
                    <Field label={t('brands.visibility')} labelVariant="form" htmlFor="brand-visibility">
                      <Select
                        value={visibility}
                        disabled={!!base}
                        onValueChange={(value) => {
                          if (value === 'personal' || value === 'organization' || value === 'platform')
                            setDraft({ ...draft, visibility: value })
                        }}
                      >
                        <SelectTrigger id="brand-visibility" className="w-full min-w-36 max-md:h-11">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(['personal', 'organization', 'platform'] as const).map(
                            (item) =>
                              (item === 'personal' || item === visibility || permissions.data?.[item]) && (
                                <SelectItem key={item} value={item}>
                                  {t(`brands.${item}`)}
                                </SelectItem>
                              ),
                          )}
                        </SelectContent>
                      </Select>
                    </Field>
                  </CardBody>
                </Card>
                <BrandFields
                  content={content}
                  base={initial.base}
                  assets={available}
                  onUpload={(asset) => {
                    setUploads((items) => [asset, ...items.filter((item) => item.id !== asset.id)])
                    assets.retry()
                  }}
                  onChange={(content) => setDraft({ ...draft, content })}
                />
              </fieldset>
            </form>
          </div>
        </div>
      </DashContent>
      <ConfirmDialog
        open={!!discard}
        title={t('brands.discard')}
        description={t('brands.discardHint')}
        confirmLabel={t('brands.discardAction')}
        destructive
        onOpenChange={(open) => {
          if (!open) setDiscard(null)
        }}
        onConfirm={() => discard?.()}
      />
    </>
  )
}
