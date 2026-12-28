import { useEffect, useMemo, useState } from 'react'
import type { Frame } from '../../shared/types'
import { aliasOf, tokenLabel } from '../../shared/designTokens'
import { frameShows, requestFrame } from '../lib/frameBridge'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { frameHtmlReady } from '../lib/pages'
import { type PlainMessageKey, useT } from '../lib/i18n'
import { colorAlpha, rgbToHex } from '../lib/cssValues'
import { repeatProperties, styleDifferences, stylePeers, type StyleGroup, type StyleSample } from '../lib/repeatStyle'
import { Button } from './ui/button'
import { Pressable } from './ui/pressable'
import { Checkbox } from './ui/checkbox'
import { Switch } from './ui/switch'
import { LayersIcon, ChevronDownIcon, XIcon } from './ui/icons'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

type Peers = NonNullable<ReturnType<typeof stylePeers>>
type Selection = { frame: Frame; selector: string }
const labels: Record<StyleGroup, PlainMessageKey> = {
  typography: 'inspector.repeatType',
  ink: 'inspector.rowColor',
  radius: 'inspector.cornerRadius',
  fill: 'inspector.fillColor',
  shadow: 'inspector.repeatShadow',
  opacity: 'inspector.rowOpacity',
}

let nextReview = 0

export function RepeatStyle({ frame, selector }: Selection) {
  const t = useT()
  const editable =
    useStore((s) => canEditOpenCanvas(s) && !s.streams[frame.id] && frameHtmlReady(s, frame.id)) && !frame.locked
  const peers = useMemo(() => editable && stylePeers(frame.html, selector), [editable, frame.html, selector])
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  if (!peers && open) setOpen(false)
  if (!peers) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Pressable
          aria-label={t('inspector.repeatStyle')}
          layout="inline"
          className="w-full gap-2 border-b border-line-soft px-3 py-2 text-label text-ink-soft hover:bg-sub hover:text-ink data-[state=open]:bg-sub"
        >
          <LayersIcon size="rail" />
          <span className="flex-1">{t('inspector.repeatStyle')}</span>
          <span className="font-mono text-caption">{peers.count > 100 ? '100+' : peers.count}</span>
          <ChevronDownIcon size="rail" />
        </Pressable>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={4}
        aria-label={t('inspector.repeatStyle')}
        className="w-[min(244px,calc(100vw-24px))]"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <StyleReview
          key={attempt}
          frame={frame}
          selector={selector}
          peers={peers}
          close={() => setOpen(false)}
          retry={() => setAttempt(attempt + 1)}
        />
      </PopoverContent>
    </Popover>
  )
}

function current({ frame, selector }: Selection) {
  const state = useStore.getState()
  const live = state.canvas?.frames.find((f) => f.id === frame.id)
  return (
    canEditOpenCanvas(state) &&
    !state.streams[frame.id] &&
    frameHtmlReady(state, frame.id) &&
    live?.html === frame.html &&
    !live.locked &&
    state.selectedElement?.frameId === frame.id &&
    state.selectedElement.selector === selector
  )
}

async function reviewStyles(initial: Selection, id: number, signal: AbortSignal) {
  const { selector } = initial
  // A just-typed value has a short debounce. Start the review *after*
  // that edit enters history, or it would invalidate its own preview.
  if (!(await requestFrame(initial.frame.id, 'tondo:settle', {})) || signal.aborted) return
  const frame = useStore.getState().canvas?.frames.find((f) => f.id === initial.frame.id)
  if (!frame || !(await frameShows(frame.id, frame.html)) || signal.aborted || !current({ frame, selector })) return
  const peers = stylePeers(frame.html, selector)
  if (!peers) return
  const candidates = peers.targets()
  const result = await requestFrame(frame.id, 'tondo:repeat-style', {
    id,
    phase: 'read',
    selectors: [selector, ...candidates.map((peer) => peer.selector)],
    properties: repeatProperties(peers.text),
  })
  const source = result?.samples?.[0]
  if (!source) return
  const rows = candidates.flatMap((peer, index) => {
    const sample = result.samples?.[index + 1]
    return sample ? [{ ...peer, sample, changes: styleDifferences(source, sample) }] : []
  })
  if (!rows.length) return
  const groups = [...new Set(rows.flatMap((row) => [...row.changes.keys()]))]
  return { id, frame, selector, source, rows, groups }
}

type Review = NonNullable<Awaited<ReturnType<typeof reviewStyles>>>

function StyleReview({
  frame,
  selector,
  peers,
  close,
  retry,
}: Selection & { peers: Peers; close: () => void; retry: () => void }) {
  const t = useT()
  const [initial] = useState({ frame, selector })
  const [review, setReview] = useState<Review>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [excluded, setExcluded] = useState<string[]>([])
  const [ignored, setIgnored] = useState<StyleGroup[]>([])
  const stale = !!review && frame.html !== review.frame.html
  // Use the Layers panel's outline for pointer and keyboard navigation.
  function highlight(path: string, on: boolean) {
    const s = useStore.getState()
    if (on) s.setHoveredLayer({ frameId: frame.id, selector: path })
    else if (s.hoveredLayer?.frameId === frame.id && s.hoveredLayer.selector === path) s.setHoveredLayer(null)
  }
  useEffect(() => {
    if (stale || failed) return
    const id = ++nextReview
    const controller = new AbortController()
    void reviewStyles(initial, id, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result) setReview(result)
      else setFailed(true)
    })
    return () => {
      controller.abort()
      const state = useStore.getState()
      if (state.hoveredLayer?.frameId === initial.frame.id) state.setHoveredLayer(null)
      void requestFrame(initial.frame.id, 'tondo:repeat-style', { id, phase: 'cancel' })
    }
  }, [initial, stale, failed])
  const edits = useMemo(
    () =>
      review?.rows.flatMap((row) => {
        if (excluded.includes(row.selector)) return []
        const styles: Record<string, string> = {}
        for (const [group, patch] of row.changes) if (!ignored.includes(group)) Object.assign(styles, patch)
        return Object.keys(styles).length ? [{ selector: row.selector, styles }] : []
      }) ?? [],
    [review, excluded, ignored],
  )
  useEffect(() => {
    if (!review || failed || stale || busy) return
    let live = true
    void requestFrame(frame.id, 'tondo:repeat-style', {
      id: review.id,
      phase: 'preview',
      source: selector,
      targets: preview ? edits : [],
    }).then((reply) => {
      if (!live) return
      if (!reply?.ok) setFailed(true)
      else setUnavailable(!!reply.previewUnavailable)
    })
    return () => {
      live = false
    }
  }, [review, failed, stale, busy, frame.id, selector, preview, edits])

  async function apply() {
    if (!review || busy || !edits.length) return
    if (!current(review)) return setFailed(true)
    setBusy(true)
    const result = await requestFrame(frame.id, 'tondo:repeat-style', {
      id: review.id,
      phase: 'apply',
      source: selector,
      targets: edits,
    })
    if (result?.ok) close()
    else {
      setBusy(false)
      setFailed(true)
    }
  }
  function selectTogether() {
    if (!review || !current(review)) return setFailed(true)
    const selected = review.rows.filter((row) => !excluded.includes(row.selector)).map((row) => row.selector)
    close()
    useStore.getState().pickElements(frame.id, [...selected, selector])
  }

  return (
    <>
      <div className="flex items-center gap-2 px-3 pt-2 pb-1">
        <span className="min-w-0 flex-1 truncate font-medium" title={peers.role}>
          {peers.role}
        </span>
        <Button variant="bare" size="icon-sm" aria-label={t('common.close')} onClick={close}>
          <XIcon size="rail" />
        </Button>
      </div>
      {failed || (stale && !busy) ? (
        <p className="px-3 pb-3 text-label text-ink-soft" role="alert">
          {t('inspector.repeatChanged')}{' '}
          <Button size="inline" variant="link" onClick={retry}>
            {t('common.retry')}
          </Button>
        </p>
      ) : !review ? (
        <p className="px-3 pb-3 text-label text-ink-soft" role="status">
          {t('common.loading')}
        </p>
      ) : (
        <>
          <div className="px-2 pb-2">
            {review.groups.length === 0 && <p className="px-1 text-label text-ink-soft">{t('inspector.sameStyle')}</p>}
            {review.groups.map((group) => (
              <label
                key={group}
                className="relative flex min-h-8 cursor-pointer items-center gap-2 rounded-row px-1 hover:bg-sub"
              >
                <Checkbox
                  boxClassName="size-4"
                  aria-label={t(labels[group])}
                  checked={!ignored.includes(group)}
                  disabled={busy}
                  onChange={(event) =>
                    setIgnored(event.target.checked ? ignored.filter((item) => item !== group) : [...ignored, group])
                  }
                />
                <span className="shrink-0 text-label">{t(labels[group])}</span>
                <StyleValue source={review.source} group={group} />
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between border-t border-line-soft px-3 pt-2 pb-1 text-caption text-ink-soft">
            <span>{t('inspector.repeatTargets', { count: review.rows.length })}</span>
            <Button
              size="inline"
              variant="bare"
              disabled={busy}
              onClick={() => setExcluded(excluded.length ? [] : review.rows.map((row) => row.selector))}
            >
              {excluded.length ? t('actions.selectAll') : t('inspector.repeatClear')}
            </Button>
          </div>
          <div className="max-h-48 overflow-y-auto overscroll-contain px-2 pb-2">
            {review.rows.map(({ selector: path, name, changes, sample }) => (
              <label
                key={path}
                onPointerEnter={() => highlight(path, true)}
                onPointerLeave={() => highlight(path, false)}
                onFocus={() => highlight(path, true)}
                onBlur={() => highlight(path, false)}
                className="relative flex min-h-8 cursor-pointer items-center gap-2 rounded-row px-1 hover:bg-sub"
              >
                <Checkbox
                  boxClassName="size-4"
                  aria-label={name}
                  checked={!excluded.includes(path)}
                  disabled={busy}
                  onChange={(event) =>
                    setExcluded(event.target.checked ? excluded.filter((item) => item !== path) : [...excluded, path])
                  }
                />
                <span className="flex-1 truncate text-label" title={name}>
                  {name}
                </span>
                <PreviousStyle sample={sample} changes={changes} ignored={ignored} />
              </label>
            ))}
          </div>
          {peers.count > 100 && <p className="px-3 pb-2 text-caption text-ink-soft">{t('inspector.repeatLimit')}</p>}
          <div className="border-t border-line-soft p-3">
            {unavailable && (
              <p role="status" className="mb-2 text-caption text-ink-soft">
                {t('inspector.repeatNoPreview')}
              </p>
            )}
            {review.groups.length > 0 && (
              <div className="mb-2 flex items-center justify-between gap-1">
                <label className="flex cursor-pointer items-center gap-1.5 text-caption text-ink-soft">
                  <Switch
                    size="sm"
                    className="data-[state=checked]:bg-ink"
                    checked={preview && !unavailable && !!edits.length}
                    disabled={busy || unavailable || !edits.length}
                    onCheckedChange={setPreview}
                  />
                  {t('inspector.repeatPreview')}
                </label>
                <Button
                  size="sm"
                  variant="primary"
                  aria-live="polite"
                  disabled={!edits.length || busy}
                  onClick={() => void apply()}
                >
                  {t('inspector.repeatApply', { count: edits.length })}
                </Button>
              </div>
            )}
            <Button
              block
              size="sm"
              variant={review.groups.length ? 'bare' : 'default'}
              disabled={busy || excluded.length === review.rows.length}
              onClick={selectTogether}
            >
              {t('inspector.selectTogether')}
            </Button>
          </div>
        </>
      )}
    </>
  )
}

function StyleValue({ source, group }: { source: StyleSample; group: StyleGroup }) {
  const { values, inline } = source
  const property = {
    ink: 'color',
    fill: 'background-color',
    radius: 'border-radius',
    shadow: 'box-shadow',
    opacity: 'opacity',
    typography: 'font-family',
  }[group]
  const value = values[property] ?? ''
  const token = aliasOf(inline[property] ?? '')
  const shadowColor = group === 'shadow' ? value.match(/^rgba?\([^)]+\)/)?.[0] : undefined
  const color = group === 'ink' || group === 'fill' ? value : shadowColor
  let label = value
  if (token) label = tokenLabel(token)
  else if (shadowColor)
    label = value
      .slice(shadowColor.length)
      .trim()
      .replace(/\b0px\b/g, '0')
  else if (color && colorAlpha(value) === 1) label = rgbToHex(value) ?? value
  else if (group === 'typography') label = [value.split(',')[0]?.replace(/["']/g, ''), values['font-size']].join(' · ')
  else if (group === 'opacity') label = Math.round(Number(value) * 100) + '%'
  return (
    <span className="ml-auto flex min-w-0 items-center gap-1.5 text-caption text-ink-soft">
      {color && <span className="size-3 shrink-0 rounded-tag shadow-ring" style={{ backgroundColor: color }} />}
      <span className="truncate" title={token ? label : value}>
        {label}
      </span>
    </span>
  )
}

function PreviousStyle({
  sample,
  changes,
  ignored,
}: {
  sample: StyleSample
  changes: ReturnType<typeof styleDifferences>
  ignored: StyleGroup[]
}) {
  const t = useT()
  const changed = (group: StyleGroup) => changes.has(group) && !ignored.includes(group)
  const { values } = sample
  const color = changed('ink') ? values.color : changed('fill') ? values['background-color'] : undefined
  const size = changed('typography')
    ? values['font-size']
    : changed('radius')
      ? values['border-radius']
      : changed('opacity')
        ? Math.round(Number(values.opacity) * 100) + '%'
        : ''
  return (
    <span className="flex max-w-20 items-center gap-1 text-caption text-ink-soft" aria-hidden>
      <span className="truncate">{changes.size ? size : t('inspector.sameStyleShort')}</span>
      {color && <span className="size-2.5 shrink-0 rounded-tag shadow-ring" style={{ backgroundColor: color }} />}
    </span>
  )
}
