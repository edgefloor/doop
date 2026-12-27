import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ApiError, req } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { useTondo } from '@/lib/tondo'
import type { LearnDashboard, LearnDraft, LearnScope } from '../../../shared/learn'
import { resourceChoices, type ResourceChoices, type ResourceVersion } from '../../../shared/tondoResources'
import { useLearn } from './locale'

function versionKey({ id, version }: ResourceVersion) {
  return `${id} · v${version}`
}

function VersionPicker({
  label,
  scope,
  url,
  selected,
  onChange,
}: {
  label: string
  scope: LearnScope
  url: string | null
  selected: ResourceVersion | null
  onChange: (next: ResourceVersion | null) => void
}) {
  const labels = useLearn()
  const t = useT()
  const [choices, setChoices] = useState<ResourceChoices | 'failed' | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!url) return
    let current = true
    req<ResourceChoices>(url)
      .then((result) => {
        if (current) setChoices(result)
      })
      .catch((error) => {
        if (current)
          setChoices(error instanceof ApiError && [403, 404].includes(error.status) ? { items: [] } : 'failed')
      })
    return () => {
      current = false
    }
  }, [url, retry])

  if (url && !choices) return null
  if (choices === 'failed')
    return (
      <div className="flex items-center gap-2 text-label text-ink-soft">
        {label} · {labels.failed}
        <Button
          size="sm"
          onClick={() => {
            setChoices(null)
            setRetry(retry + 1)
          }}
        >
          {t('common.retry')}
        </Button>
      </div>
    )
  const available = (choices?.items ?? []).filter((item) => item.visibility === 'platform' || item.visibility === scope)
  if (!available.length && !selected) return null
  const key = selected ? versionKey(selected) : 'none'
  return (
    <Field label={label} labelVariant="form">
      <Select
        value={key}
        onValueChange={(value) => {
          const match = available.find((item) => versionKey(item) === value)
          onChange(match ? { id: match.id, version: match.version } : null)
        }}
      >
        <SelectTrigger aria-label={label} className="w-full max-md:h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{labels.none}</SelectItem>
          {selected && !available.some((item) => versionKey(item) === key) && (
            <SelectItem value={key} disabled>
              {key} · {labels.unavailable}
            </SelectItem>
          )}
          {available.map((item) => (
            <SelectItem key={versionKey(item)} value={versionKey(item)}>
              {item.name} · v{item.version}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

export function Resources({
  providers,
  draft,
  update,
}: {
  providers: LearnDashboard['providers']
  draft: LearnDraft
  update: (changes: Partial<LearnDraft>) => void
}) {
  const labels = useLearn()
  const brand = draft.brand
  // Independent installations launch on personal canvases. Only hosted
  // organization lessons can draw from organization-scoped resources.
  const scope = useTondo() ? draft.scope : 'platform'
  return (
    <>
      <VersionPicker
        label={labels.template}
        url={providers.templates ? resourceChoices.templates : null}
        scope={scope}
        selected={draft.template}
        onChange={(template) => update({ template })}
      />
      <VersionPicker
        label={labels.brand}
        url={providers.brands ? resourceChoices.brands : null}
        scope={scope}
        selected={brand?.kit ?? null}
        onChange={(kit) => update({ brand: kit ? { kit, mode: brand?.mode ?? 'copy' } : null })}
      />
      {brand && providers.brands && (
        <Field label={labels.mode} labelVariant="form">
          <Select
            value={brand.mode}
            onValueChange={(mode) => {
              if (mode === 'copy' || mode === 'linked') update({ brand: { ...brand, mode } })
            }}
          >
            <SelectTrigger aria-label={labels.mode} className="w-full max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="copy">{labels.copy}</SelectItem>
              <SelectItem value="linked">{labels.linked}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      )}
    </>
  )
}
