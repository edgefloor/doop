import { useT } from '@/lib/i18n'
import { ArrowRightIcon, CheckIcon } from '@/components/ui/icons'
import { Segmented, SegmentedItem } from '@/components/ui/segmented'
import type { BrandDecisions, BrandTokenChange } from '../../../shared/brands'
import { tokenLabel, type DesignTokenInput, type TokenType } from '../../../shared/designTokens'

function typeLabel(type: TokenType) {
  return `panels.tokensType${type[0]!.toUpperCase()}${type.slice(1)}` as `panels.tokensType${Capitalize<TokenType>}`
}

function Value({ value, color, fallback }: { value?: string; color: boolean; fallback: string }) {
  if (!value) return <span className="text-label text-ink-soft">{fallback}</span>
  return (
    <span className="flex min-w-0 items-center gap-2 font-mono text-label font-normal wrap-anywhere">
      {color && !value.includes('var(') && (
        <span aria-hidden className="size-5 shrink-0 rounded-tag shadow-ring" style={{ backgroundColor: value }} />
      )}
      {value}
    </span>
  )
}

function Choice({
  choice,
  token,
  active,
  themes,
}: {
  choice: 'keep' | 'replace'
  token?: DesignTokenInput
  active: boolean
  themes: string[]
}) {
  const t = useT()
  const keep = choice === 'keep'
  return (
    <SegmentedItem value={choice} className="grid min-w-0 content-start gap-1.5 px-2.5 py-2 text-left sm:flex-1">
      <span className="flex items-center justify-between gap-1">
        {keep ? t('brands.keepLocal') : t('brands.useKit')}
        {active && <CheckIcon size="rail" className="shrink-0 text-brand" aria-hidden />}
      </span>
      <Value
        value={token?.value}
        color={token?.type === 'color'}
        fallback={t(keep ? 'brands.missing' : 'brands.removeValue')}
      />
      {themes.map((theme) => (
        <span key={theme} className="grid gap-1">
          <span className="text-caption font-normal text-ink-soft wrap-anywhere">{theme}</span>
          <Value
            value={token?.themes?.[theme]}
            color={token?.type === 'color'}
            fallback={t(keep ? 'brands.missing' : 'brands.removeValue')}
          />
        </span>
      ))}
    </SegmentedItem>
  )
}

export function BrandTokenDiff({
  change: { name, current, incoming, local },
  decision,
  choose,
}: {
  change: BrandTokenChange
  decision?: BrandDecisions[string]
  choose?: (value: BrandDecisions[string]) => void
}) {
  const t = useT()
  const themes = [...new Set([...Object.keys(current?.themes ?? {}), ...Object.keys(incoming?.themes ?? {})])].filter(
    (theme) => current?.themes?.[theme] !== incoming?.themes?.[theme],
  )
  const typeChange = current && incoming && current.type !== incoming.type
  return (
    <li className="grid gap-1.5 py-2.5 text-body">
      <span className="font-medium wrap-anywhere">{tokenLabel(name)}</span>
      {local && decision && choose ? (
        <Segmented
          value={decision}
          aria-label={name}
          onValueChange={(v) => choose(v === 'replace' ? 'replace' : 'keep')}
        >
          <Choice choice="keep" token={current} themes={themes} active={decision === 'keep'} />
          <Choice choice="replace" token={incoming} themes={themes} active={decision === 'replace'} />
        </Segmented>
      ) : (
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <Value value={current?.value} color={current?.type === 'color'} fallback={t('brands.missing')} />
          <ArrowRightIcon className="text-ink-faint" size="rail" />
          <Value value={incoming?.value} color={incoming?.type === 'color'} fallback={t('brands.removeValue')} />
        </div>
      )}
      {typeChange && (
        <span className="text-label text-ink-soft">
          {t(typeLabel(current.type))} → {t(typeLabel(incoming.type))}
        </span>
      )}
      {local && !incoming && current?.description && (
        <span className="text-label text-ink-soft">{current.description}</span>
      )}
      {!local &&
        themes.map((theme) => {
          const before = current?.themes?.[theme]
          const after = incoming?.themes?.[theme]
          return (
            <div
              className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-3 gap-y-1 text-label text-ink-soft"
              key={theme}
            >
              <span className="col-span-full wrap-anywhere">{theme}</span>
              <Value value={before} color={current?.type === 'color'} fallback={t('brands.missing')} />
              <ArrowRightIcon size="rail" />
              <Value value={after} color={incoming?.type === 'color'} fallback={t('brands.removeValue')} />
            </div>
          )
        })}
    </li>
  )
}
