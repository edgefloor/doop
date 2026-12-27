import { useEffect, useId, useState } from 'react'
import type {
  BrandApplication,
  ResourceChoice,
  ResourceVersion,
  ResourceVisibility,
} from '../../../shared/tondoResources'
import { useT } from '../../lib/i18n'
import { templateBrands } from '../../lib/tondoTemplates'
import { Field } from '../ui/field'
import { Segmented, SegmentedItem } from '../ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

const versionKey = ({ id, version }: ResourceVersion) => `${id}:${version}`

type Props = {
  workspaceId: string | null
  value?: BrandApplication
  onChange: (value: BrandApplication | undefined) => void
  defaultKit?: BrandApplication
  visibility?: ResourceVisibility
}

export function BrandPicker({ workspaceId, value, onChange, defaultKit, visibility }: Props) {
  const t = useT()
  const id = useId()
  const [available, setChoices] = useState<ResourceChoice[] | null>()
  useEffect(() => {
    let live = true
    templateBrands(workspaceId).then(
      (items) => {
        if (live) setChoices(items)
      },
      () => {
        if (live) setChoices(null)
      },
    )
    return () => {
      live = false
    }
  }, [workspaceId])

  if (available === undefined) return null
  const choices = available?.filter(
    (item) =>
      !visibility ||
      visibility === 'personal' ||
      item.visibility === 'platform' ||
      (visibility === 'organization' && item.visibility === 'organization'),
  )
  const selected = value ?? defaultKit
  const kit = choices?.find((item) => selected && versionKey(item) === versionKey(selected.kit))
  const missing = selected && !kit
  if (!selected && choices?.length === 0) return null

  return (
    <Field
      label={t('templates.templateBrand')}
      labelVariant="form"
      htmlFor={id}
      hint={
        missing
          ? t('templates.kitMissing', { version: selected.kit.version })
          : available === null
            ? t('templates.kitsFailed')
            : undefined
      }
    >
      <Select
        value={value ? versionKey(value.kit) : 'default'}
        onValueChange={(key) => {
          const choice = choices?.find((item) => versionKey(item) === key)
          onChange(
            choice ? { kit: { id: choice.id, version: choice.version }, mode: selected?.mode ?? 'copy' } : undefined,
          )
        }}
      >
        <SelectTrigger id={id} className="w-full" disabled={!choices?.length && !value}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-w-[min(440px,calc(100vw-24px))]">
          {value && !kit && (
            <SelectItem value={versionKey(value.kit)} disabled>
              {t('templates.templateBrand')} · v{value.kit.version}
            </SelectItem>
          )}
          <SelectItem value="default">
            {defaultKit
              ? t('templates.defaultKit', {
                  name:
                    choices?.find((item) => versionKey(item) === versionKey(defaultKit.kit))?.name ??
                    t('templates.templateBrand'),
                  version: defaultKit.kit.version,
                })
              : t('templates.noKit')}
          </SelectItem>
          {choices?.map((choice) => (
            <SelectItem key={versionKey(choice)} value={versionKey(choice)}>
              {choice.name} · v{choice.version}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selected && kit && (
        <Segmented
          className="mt-2 w-fit"
          aria-label={t('templates.kitMode')}
          value={selected.mode}
          onValueChange={(mode) => {
            if (mode === 'copy' || mode === 'linked') onChange({ kit: selected.kit, mode })
          }}
        >
          <SegmentedItem value="copy">{t('templates.copyKit')}</SegmentedItem>
          <SegmentedItem value="linked">{t('templates.linkKit')}</SegmentedItem>
        </Segmented>
      )}
    </Field>
  )
}
