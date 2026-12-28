import { useContext, useRef, useState, type ReactNode } from 'react'
import { useValueScrub } from '@/hooks/use-value-scrub'
import { useT } from '@/lib/i18n'
import { SpaceIcon, VerticalPaddingIcon } from './ui/icons'
import { Input } from './ui/input'
import { NumberField, PropertyScrubContext, type FieldToken } from './ui/property-field'

type Metric = 'line-height' | 'letter-spacing'

/** One scrub step is a hundredth of a line or a thousandth of an em of
 * tracking. Scale the gesture, never the entered or saved CSS value. */
function adjustment(property: Metric, value: string) {
  const leading = property === 'line-height'
  const start = value === 'normal' ? (leading ? '1.2' : '0px') : value
  const match = /^([+-]?(?:\d*\.)?\d+)([a-z%]*)$/i.exec(start)
  if (!match) return null
  const unit = match[2] || (leading ? '' : 'px')
  const relative = /^(?:r?em|ex|ch|cap|lh|rlh|vw|vh|vmin|vmax)?$/i.test(unit)
  const scale = leading ? (relative ? 100 : 1) : relative ? 1000 : 10
  const min = leading ? 0 : -Infinity
  return {
    value: Number(match[1]) * scale,
    min,
    css: (steps: number) => Number((Math.max(min, steps) / scale).toFixed(6)) + unit,
  }
}

export function TextMetricField({
  property,
  value,
  token,
  trailing,
  onCommit,
}: {
  property: Metric
  value: string | null
  token?: FieldToken
  trailing: ReactNode
  onCommit: (value: string | null) => void
}) {
  const t = useT()
  const leading = property === 'line-height'
  const Icon = leading ? VerticalPaddingIcon : SpaceIcon
  const label = leading ? t('panels.tokensTypeLineHeight') : t('panels.tokensTypeLetterSpacing')
  const hint = leading ? t('inspector.lineHeightHint') : t('inspector.letterSpacingHint')
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [preview, setPreview] = useState('')
  const shown = value === 'normal' ? '' : (value ?? '')
  const placeholder = value === null ? t('inspector.mixed') : value === 'normal' ? t('inspector.textNormal') : undefined
  const step = adjustment(property, draft ?? value ?? '')
  const lifecycle = useContext(PropertyScrubContext)
  const scrub = useValueScrub({
    onStart: () => {
      setPreview(shown)
      lifecycle?.onStart()
    },
    onEnd: lifecycle?.onEnd,
    value: step ? String(step.value) : '',
    min: step?.min,
    onClick: () => input.current?.select(),
    onChange: (steps) => {
      const css = step!.css(Number(steps))
      setDraft(null)
      setPreview(css)
      onCommit(css)
    },
  })
  function commit() {
    if (draft === null) return
    setDraft(null)
    let css = draft.trim()
    if (!css) return onCommit(null)
    if (!leading && /^[+-]?(?:\d*\.)?\d+$/.test(css)) css += 'px'
    if (css !== value && CSS.supports(property, css)) onCommit(css)
  }
  if (token)
    return (
      <NumberField
        label={label}
        prefix={<Icon size="rail" />}
        token={token}
        trailing={trailing}
        value={null}
        unit=""
        onCommit={(n) => onCommit(String(n))}
      />
    )
  return (
    <label data-field className="group relative min-w-0 flex-1">
      <Input
        ref={input}
        variant="field"
        inputSize="auto"
        className="pr-7 pl-[26px]"
        aria-label={label}
        title={hint}
        placeholder={placeholder}
        value={scrub.scrubbing ? preview : (draft ?? shown)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setDraft(null)
            e.currentTarget.select()
          }
          if ((e.key === 'Backspace' || e.key === 'Delete') && !e.currentTarget.value) setDraft('')
          if (step && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault()
            setDraft(null)
            const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1)
            onCommit(step.css(step.value + delta))
          }
        }}
      />
      <span
        aria-hidden
        data-scrub={scrub.canScrub || undefined}
        title={scrub.canScrub ? t('inspector.scrubHint') : hint}
        className="absolute inset-y-0 left-0 grid w-[22px] place-items-center pl-2 text-ink-faint data-scrub:cursor-ew-resize data-scrub:touch-none data-scrub:hover:text-ink"
        onPointerDown={scrub.onPointerDown}
        onClick={(e) => {
          if (scrub.canScrub) e.preventDefault()
        }}
      >
        <Icon size="rail" />
      </span>
      <span className="absolute inset-y-0 right-1 flex items-center">{trailing}</span>
    </label>
  )
}
