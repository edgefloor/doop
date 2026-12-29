import { useState } from 'react'
import type { ElementInfo, StylePatch } from '../lib/frameBridge'
import { useT } from '../lib/i18n'
import { withFallbacks } from '../lib/fontFaces'
import { FontNotice, ItalicButton, useFontChoices } from './FontControls'
import { SelectField } from './ui/property-field'
import { IconButton } from './ui/icon-button'
import { AlignCenterIcon, AlignJustifyIcon, AlignLeftIcon, AlignRightIcon, MinusIcon, PlusIcon } from './ui/icons'
import { Input } from './ui/input'
import { Segmented, SegmentedItem } from './ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

const alignments = [
  ['left', 'inspector.alignLeft', AlignLeftIcon],
  ['center', 'inspector.alignCenter', AlignCenterIcon],
  ['right', 'inspector.alignRight', AlignRightIcon],
  ['justify', 'inspector.justify', AlignJustifyIcon],
] as const

function alignment({ textAlign, direction }: ElementInfo) {
  if (textAlign === 'start') return direction === 'rtl' ? 'right' : 'left'
  if (textAlign === 'end') return direction === 'rtl' ? 'left' : 'right'
  return textAlign
}

function typedSize(draft: string | null) {
  const text = draft?.trim().replace(',', '.')
  if (!text || !/^\d*\.?\d*$/.test(text)) return null
  const n = Number(text)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** The panel keys this block by selection so drafts and pending taps
 * belong to one layer, even while the frame is being re-inspected. */
export function MobileTypeControls({ info, apply }: { info: ElementInfo; apply: (patch: StylePatch) => void }) {
  const t = useT()
  const size = info.textMixed?.fontSize ? null : info.fontSize
  const [draft, setDraft] = useState<string | null>(null)
  // Each tap writes immediately. An earlier reply in a burst must not unwind
  // a later tap, but a fresh, unrelated size (e.g. undo) takes precedence.
  const [seen, setSeen] = useState(info)
  const [pending, setPending] = useState<number[]>([])
  if (seen !== info) {
    setSeen(info)
    if (pending.length) {
      const index = size === null ? -1 : pending.indexOf(size)
      setPending(index < 0 ? [] : pending.slice(index + 1))
    }
  }
  const current = pending.at(-1) ?? size
  const base = draft === null ? current : typedSize(draft)

  function commit(value: number | null) {
    setDraft(null)
    if (value === null || value === current) return
    setPending([...pending, value])
    apply({ 'font-size': `${value}px` })
  }

  function step(delta: number) {
    if (base === null || (delta < 0 && base <= 1)) return
    commit(Math.max(1, Number((base + delta).toFixed(2))))
  }

  const fonts = useFontChoices(info, info.textMixed?.fontFamily, info.textMixed?.fontStyle)
  return (
    <div className="grid min-w-0 gap-2">
      <SelectField
        label={t('inspector.fontFamily')}
        value={info.textMixed?.fontFamily ? null : info.fontFamily}
        placeholder={t('inspector.mixed')}
        className="h-11 min-h-11 rounded-control px-3 text-copy [&_select]:h-full"
        options={fonts.options}
        onChange={(value) => apply({ 'font-family': withFallbacks(value, info.fontFamily) })}
      />
      <div className="flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-control bg-sub px-3 text-label text-ink-soft focus-within:bg-surface focus-within:shadow-elevation-1-focus">
          <span className="flex-none">{t('inspector.rowSize')}</span>
          <Input
            variant="bare"
            inputSize="lg"
            className="text-right font-mono"
            aria-label={t('inspector.fontSize')}
            inputMode="decimal"
            enterKeyHint="done"
            placeholder={t('inspector.mixed')}
            value={draft ?? current ?? ''}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => commit(typedSize(draft))}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (!['Enter', 'Escape', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Enter') event.currentTarget.blur()
              else if (event.key === 'Escape') setDraft(null)
              else step((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1))
            }}
          />
          <span aria-hidden>px</span>
        </label>
        <IconButton
          aria-label={t('actions.fontSizeDown')}
          className="ph-no-rageclick size-11 touch-manipulation bg-sub"
          disabled={base === null || base <= 1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(-1)}
        >
          <MinusIcon />
        </IconButton>
        <IconButton
          aria-label={t('actions.fontSizeUp')}
          className="ph-no-rageclick size-11 touch-manipulation bg-sub"
          disabled={base === null}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(1)}
        >
          <PlusIcon />
        </IconButton>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <Select
          value={info.textMixed?.fontWeight ? '' : info.fontWeight}
          onValueChange={(value) => apply({ 'font-weight': value })}
        >
          <SelectTrigger aria-label={t('inspector.fontWeight')} className="h-11 w-20 gap-1 px-2">
            <SelectValue placeholder={t('inspector.mixed')} />
          </SelectTrigger>
          <SelectContent>
            {fonts.weights.map((weight) => (
              <SelectItem key={weight} value={weight} className="min-h-11 font-mono">
                {weight}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ItalicButton info={info} mixed={info.textMixed?.fontStyle} mobile apply={apply} />
        <Segmented
          className="min-w-0 flex-1 p-0.5"
          aria-label={t('inspector.textAlignment')}
          value={alignment(info)}
          onValueChange={(value) => apply({ 'text-align': value })}
        >
          {alignments.map(([value, label, Icon]) => (
            <SegmentedItem
              key={value}
              value={value}
              aria-label={t(label)}
              className="grid h-10 min-w-0 place-items-center p-0 sm:flex-1"
            >
              <Icon />
            </SegmentedItem>
          ))}
        </Segmented>
      </div>
      <FontNotice info={info} missing={fonts.missing} mobile apply={apply} />
    </div>
  )
}
