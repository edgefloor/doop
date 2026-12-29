import { useContext, useRef } from 'react'
import { colorAlpha, colorWithAlpha, rgbToHex } from '../lib/cssValues'
import type { ElementInfo } from '../lib/frameBridge'
import { getLocale, useT } from '../lib/i18n'
import { textContrast } from '../lib/textContrast'
import { Button } from './ui/button'
import { AlertIcon, CheckIcon } from './ui/icons'
import { NumberField, PropertyRow, PropertyScrubContext } from './ui/property-field'

/** Text paint has its own alpha, separate from the layer's opacity. */
export function textColor(info: ElementInfo, hex: string | null) {
  const alpha = info.textMixed?.color ? 1 : colorAlpha(info.color)
  return hex && alpha < 1 ? colorWithAlpha(hex, alpha) : hex
}

export function textPicker(info: ElementInfo, apply: (value: string | null) => void) {
  const bound = info.inline.color?.includes('var(')
  // Browsers resolve background:currentColor to the same RGB as the ink.
  // Never predict a replacement against a surface that might change with it.
  const paint = info.textPaint?.[0]
  const coupled = paint?.uncertainFill || (paint?.background === info.color && colorAlpha(info.color) > 0)
  return {
    opacity: !bound && !info.textMixed?.color && <TextOpacity info={info} apply={apply} />,
    details: (preview: string | null) => (
      <TextContrast info={info} preview={coupled ? null : preview} apply={bound || coupled ? undefined : apply} />
    ),
  }
}

function TextOpacity({ info, apply }: { info: ElementInfo; apply: (value: string) => void }) {
  const t = useT()
  const value = Math.round(colorAlpha(info.color) * 100)
  const scrub = useContext(PropertyScrubContext)
  const pending = useRef<number | null>(null)
  function commit(percent: number) {
    apply(colorWithAlpha(rgbToHex(info.color, true) ?? info.color, percent / 100))
  }
  // The phone panel has no preview transaction. Let the field display its
  // draft through the drag and send one edit on release.
  const deferred = {
    onStart() {
      pending.current = value
    },
    onEnd(cancel: boolean) {
      const percent = pending.current
      pending.current = null
      if (!cancel && percent !== null && percent !== value) commit(percent)
    },
  }
  return (
    <PropertyScrubContext.Provider value={scrub ?? deferred}>
      <NumberField
        label={t('inspector.textOpacity')}
        unit="%"
        value={value}
        max={100}
        className="gap-0 px-1!"
        onCommit={(percent) => {
          if (pending.current === null) commit(percent)
          else pending.current = percent
        }}
      />
    </PropertyScrubContext.Provider>
  )
}

/** The rail also shows the reading for a bound token. Only the literal picker offers a replacement. */
export function TextContrast({
  info,
  preview,
  apply,
}: {
  info: ElementInfo
  preview?: string | null
  apply?: (value: string | null) => void
}) {
  const t = useT()
  const status = useRef<HTMLDivElement>(null)
  // WCAG AA large text starts at 18pt, or 14pt bold, in CSS pixels.
  const large = info.fontSize !== null && info.fontSize >= (Number(info.fontWeight) >= 700 ? (14 * 4) / 3 : 24)
  const target = large ? 3 : 4.5
  const color = preview ? textColor(info, preview) : info.color
  const result = info.textPaint && color && textContrast(color, info.textPaint, target)
  if (!result) {
    return preview !== undefined ? (
      <p role="status" className="border-t border-line-soft pt-2 text-label text-ink-soft">
        {t('inspector.contrastUnknown')}
      </p>
    ) : null
  }
  const { foreground, background, ratio, suggestion } = result
  const passes = ratio >= target
  // A 4.499:1 reading must never look like a passing 4.5:1.
  const format = (n: number) => n.toLocaleString(getLocale(), { maximumFractionDigits: 2 })
  const reading = format(passes ? ratio : Math.min(ratio, target - 0.01)) + ':1'
  const Icon = passes ? CheckIcon : AlertIcon
  const verdict = (
    <span className={passes ? 'text-success-ink' : 'text-warning-ink'}>
      <Icon className="mr-1 inline-block align-text-bottom" size={14} />
      {passes ? t('inspector.contrastPass') : t('inspector.contrastLow')}
    </span>
  )
  const threshold = t(large ? 'inspector.contrastLarge' : 'inspector.contrastNormal', { ratio: format(target) })
  if (preview === undefined)
    return (
      <PropertyRow label={t('inspector.contrast')}>
        <div className="flex flex-1 items-center justify-between gap-1 px-2 text-caption" title={threshold}>
          <span className="font-mono text-ink">{reading}</span>
          {verdict}
        </div>
      </PropertyRow>
    )
  return (
    <div className="grid gap-2 border-t border-line-soft pt-3">
      <div ref={status} role="status" tabIndex={-1} className="flex items-center gap-2.5 text-label outline-none">
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-row text-heading font-medium inset-ring inset-ring-line"
          style={{ color: foreground, backgroundColor: background }}
        >
          Aa
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-1 font-medium text-ink">
            <span>
              {t('inspector.contrast')} <span className="tabular-nums">{reading}</span>
            </span>
            {verdict}
          </div>
          <div className="mt-0.5 text-caption text-ink-soft">{threshold}</div>
        </div>
      </div>
      {passes || preview || !apply ? (
        <div className="flex min-h-8 items-center gap-1.5 text-label text-ink-soft pointer-coarse:min-h-11">
          <span className="mr-auto">{t('inspector.contrastBackground')}</span>
          <span className="size-3.5 rounded-tag inset-ring inset-ring-line" style={{ backgroundColor: background }} />
          <span className="font-mono uppercase">{background}</span>
        </div>
      ) : suggestion ? (
        <Button
          size="sm"
          className="min-h-8 pointer-coarse:min-h-11"
          onClick={() => {
            status.current?.focus()
            apply(textColor(info, suggestion))
          }}
        >
          <span className="size-3.5 rounded-tag inset-ring inset-ring-line" style={{ backgroundColor: suggestion }} />
          {t('inspector.contrastUse', { color: suggestion.toUpperCase() })}
        </Button>
      ) : (
        <p className="min-h-8 content-center text-label text-ink-soft pointer-coarse:min-h-11">
          {t('inspector.contrastOpacity')}
        </p>
      )}
    </div>
  )
}
