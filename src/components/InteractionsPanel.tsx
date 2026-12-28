import { useMemo, useRef, useState } from 'react'
import type { Frame } from '../../shared/types'
import { canvasPages, framePageId } from '../../shared/pages'
import {
  DEFAULT_PROTO_DURATION,
  defaultBackdrop,
  MAX_OVERLAY_OFFSET,
  MAX_PROTO_DELAY,
  MAX_PROTO_DURATION,
  opensOverlay,
  overlaySettings,
  type Interaction,
  type OverlayPosition,
  type OverlaySettings,
  type ProtoAction,
  type ProtoTransition,
  type ProtoTrigger,
} from '../../shared/prototype'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { isLayerLocked } from '../lib/layerEdits'
import { elementInteractions, saveInteractions, setFlowStart } from '../lib/prototype'
import { inspectElement } from '../lib/frameBridge'
import { actionById, runAction } from '../lib/actions/registry'
import { PRESENT_SHORTCUT_HINT } from '../lib/keys'
import {
  DestinationList,
  DestinationPopover,
  PrototypeDestination,
  prototypeTargets,
  type LinkSource,
} from './PrototypeDestination'
import { Button } from './ui/button'
import { Popover, PopoverAnchor, PopoverTrigger } from './ui/popover'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { IconButton } from './ui/icon-button'
import { DelayIcon, DurationIcon, PlayIcon, PlusIcon, TrashIcon } from './ui/icons'
import { Switch } from './ui/switch'
import { NumberField, PropertyRow, PropertySection, SelectField, TextField } from './ui/property-field'
import { useT, type PlainMessageKey } from '../lib/i18n'

const TRIGGERS: { value: ProtoTrigger; label: PlainMessageKey }[] = [
  { value: 'click', label: 'inspector.triggerClick' },
  { value: 'hover', label: 'inspector.triggerHover' },
  { value: 'press', label: 'inspector.triggerPress' },
  { value: 'delay', label: 'inspector.triggerDelay' },
  { value: 'key', label: 'inspector.triggerKey' },
]
const ACTIONS: { value: ProtoAction; label: PlainMessageKey }[] = [
  { value: 'navigate', label: 'inspector.actionNavigate' },
  { value: 'overlay', label: 'inspector.actionOverlay' },
  { value: 'swap-overlay', label: 'inspector.actionSwapOverlay' },
  { value: 'back', label: 'inspector.actionBack' },
  { value: 'close-overlay', label: 'inspector.actionCloseOverlay' },
  { value: 'scroll-to', label: 'inspector.actionScrollTo' },
  { value: 'url', label: 'inspector.actionUrl' },
]
const POSITIONS: { value: OverlayPosition; label: PlainMessageKey }[] = [
  { value: 'center', label: 'inspector.positionCenter' },
  { value: 'top-left', label: 'inspector.positionTopLeft' },
  { value: 'top-center', label: 'inspector.positionTopCenter' },
  { value: 'top-right', label: 'inspector.positionTopRight' },
  { value: 'bottom-left', label: 'inspector.positionBottomLeft' },
  { value: 'bottom-center', label: 'inspector.positionBottomCenter' },
  { value: 'bottom-right', label: 'inspector.positionBottomRight' },
  { value: 'anchor', label: 'inspector.positionAnchor' },
]
const TRANSITIONS: { value: ProtoTransition; label: PlainMessageKey }[] = [
  { value: 'instant', label: 'inspector.transitionInstant' },
  { value: 'dissolve', label: 'inspector.transitionDissolve' },
  { value: 'slide-left', label: 'inspector.transitionSlideLeft' },
  { value: 'slide-right', label: 'inspector.transitionSlideRight' },
  { value: 'slide-up', label: 'inspector.transitionSlideUp' },
  { value: 'slide-down', label: 'inspector.transitionSlideDown' },
  { value: 'push-left', label: 'inspector.transitionPushLeft' },
  { value: 'push-right', label: 'inspector.transitionPushRight' },
]

/** The Prototype tab of the element panel: the element's interactions, and
 *  whether its frame starts the page's flow. Every change rewrites the
 *  element's attributes through the frame save path, one undo step each. */
export function InteractionsPanel({ frame, selector }: { frame: Frame; selector: string }) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const list = useMemo(() => elementInteractions(frame.html, selector), [frame.html, selector])
  const locked = isLayerLocked(frame, selector)
  const pages = canvas ? canvasPages(canvas) : []
  const pageId = canvas ? framePageId(canvas, frame) : null
  const page = pages.find((p) => p.id === pageId)
  const targets = useMemo(() => (canvas ? prototypeTargets(canvas, frame.id) : []), [canvas, frame.id])
  const source = { frameId: frame.id, selector, targets }

  function save(next: Interaction[]) {
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    // An anchor measurement can finish after a peer or a newer edit changed the link.
    if (!live || !canEditOpenCanvas(state) || live.html !== frame.html || !saveInteractions(live, selector, next))
      state.pushNotice(t('inspector.layerNotEditable'))
  }

  return (
    <>
      <PropertySection
        title={t('inspector.interactions')}
        action={
          list &&
          !locked && (
            <AddInteraction
              key={`${frame.id}:${selector}`}
              source={{ ...source, index: list.length }}
              list={list}
              onAdd={(i) => save([...list, i])}
            />
          )
        }
      >
        {!list ? (
          <p className="text-caption text-ink-faint">{t('inspector.scriptMade')}</p>
        ) : list.length === 0 ? (
          <p className="text-caption text-ink-faint">
            {locked ? t('inspector.unlockToAdd') : t('inspector.noInteractions')}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5" data-interactions="">
            {list.map((interaction, index) => (
              <InteractionRow
                key={`${frame.id}:${selector}:${index}`}
                source={{ ...source, index }}
                shadowed={list.slice(0, index).some((other) => sameTrigger(other, interaction))}
                interaction={interaction}
                disabled={locked}
                triggerHeight={() =>
                  inspectElement(frame.id, selector)
                    .then((info) => info?.rect.height ?? 0)
                    .catch(() => 0)
                }
                onChange={(next) => save(list.map((item, i) => (i === index ? next : item)))}
                onRemove={() => save(list.filter((_, i) => i !== index))}
              />
            ))}
          </div>
        )}
      </PropertySection>
      {canvas && page && (
        <PropertySection title={t('inspector.flow')}>
          <Button
            size="sm"
            block
            data-test-prototype=""
            title={`${t('canvas.presentFromFrame')} · ${PRESENT_SHORTCUT_HINT}`}
            onClick={() => runAction(actionById('present'))}
          >
            <PlayIcon size="rail" /> {t('inspector.testFromHere')}
          </Button>
          <PropertyRow label={t('inspector.flowStartRow')}>
            <span className="flex flex-1 items-center justify-between gap-2 text-caption text-ink-soft">
              {page.startFrameId === frame.id ? t('inspector.startsHere') : t('inspector.startFlowHere')}
              <Switch
                size="sm"
                aria-label={t('inspector.startFlowHere')}
                checked={page.startFrameId === frame.id}
                onCheckedChange={(on) => setFlowStart(canvas.id, page.id, on ? frame.id : null)}
              />
            </span>
          </PropertyRow>
        </PropertySection>
      )}
    </>
  )
}

function leavesFrame(action: ProtoAction) {
  return action === 'navigate' || opensOverlay(action)
}

function withAction(i: Interaction, action: ProtoAction, destination?: string): Interaction {
  const { target: _target, overlay: _overlay, ...rest } = i
  const target = leavesFrame(action)
    ? destination
    : action === 'scroll-to'
      ? 'body'
      : action === 'url'
        ? 'https://example.com'
        : undefined
  const overlay = opensOverlay(action) ? overlaySettings(i) : undefined
  return { ...rest, action, ...(target ? { target } : {}), ...(overlay ? { overlay } : {}) }
}

function withTrigger(i: Interaction, trigger: ProtoTrigger): Interaction {
  const { delay: _delay, key: _key, ...rest } = i
  return {
    ...rest,
    trigger,
    ...(trigger === 'delay' ? { delay: 1000 } : {}),
    ...(trigger === 'key' ? { key: 'ArrowRight' } : {}),
  }
}

// The runtime runs only the first matching pointer or key action. Delays all fire.
function sameTrigger(a: Interaction, b: Interaction) {
  return a.trigger !== 'delay' && a.trigger === b.trigger && (a.trigger !== 'key' || a.key === b.key)
}

function AddInteraction({
  source,
  list,
  onAdd,
}: {
  source: LinkSource
  list: Interaction[]
  onAdd: (i: Interaction) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [trigger, setTrigger] = useState<ProtoTrigger>('click')
  const [action, setAction] = useState<ProtoAction>('navigate')
  const [key, setKey] = useState('ArrowRight')
  const hasTargets = source.targets.length > 1
  const draft = withTrigger({ trigger, action, transition: 'instant', duration: DEFAULT_PROTO_DURATION }, trigger)
  if (trigger === 'key') draft.key = key.trim() === 'Space' ? ' ' : key.trim()
  const used = list.some((i) => sameTrigger(i, draft))
  function add(id?: string) {
    onAdd(withAction(draft, action, id))
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && list.length >= 20) return useStore.getState().pushNotice(t('panels.protoInteractionLimit'))
        if (next) {
          setAction(hasTargets ? 'navigate' : 'back')
          setTrigger('click')
          setKey('ArrowRight')
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <IconButton size="sm" aria-label={t('inspector.addInteraction')}>
          <PlusIcon size="rail" />
        </IconButton>
      </PopoverTrigger>
      <DestinationPopover aria-label={t('inspector.addInteraction')}>
        <div className="flex gap-1.5 p-2">
          <SelectField
            label={t('inspector.rowTrigger')}
            value={trigger}
            options={TRIGGERS.map(({ value, label }) => ({ value, label: t(label) }))}
            onChange={setTrigger}
          />
          <SelectField
            label={t('inspector.rowAction')}
            value={action}
            options={ACTIONS.filter(({ value }) => hasTargets || !leavesFrame(value)).map(({ value, label }) => ({
              value,
              label: t(label),
            }))}
            onChange={setAction}
          />
        </div>
        {trigger === 'key' && (
          <label className="flex items-center gap-2 px-2 pb-2 text-label text-ink-soft">
            {t('inspector.rowKey')}
            <Input
              variant="field"
              inputSize="auto"
              value={key}
              maxLength={32}
              placeholder="ArrowRight"
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
        )}
        {trigger === 'key' && !draft.key ? null : used ? (
          <p className="px-3 pb-3 text-label text-ink-soft">{t('inspector.usedTrigger')}</p>
        ) : leavesFrame(action) ? (
          <DestinationList source={source} onPick={add} />
        ) : (
          <div className="px-2 pb-2">
            <Button size="sm" block onClick={() => add()}>
              {t('inspector.addInteraction')}
            </Button>
          </div>
        )}
      </DestinationPopover>
    </Popover>
  )
}

function InteractionRow({
  source,
  shadowed,
  interaction,
  disabled,
  triggerHeight,
  onChange,
  onRemove,
}: {
  source: LinkSource
  shadowed: boolean
  interaction: Interaction
  disabled: boolean
  /** the element's height in design px (0 when unknown), to open an
   *  anchored overlay just below it */
  triggerHeight: () => Promise<number>
  onChange: (next: Interaction) => void
  onRemove: () => void
}) {
  const t = useT()
  const i = interaction
  const n = source.index + 1
  const triggers = TRIGGERS.map(({ value, label }) => ({ value, label: t(label) }))
  const actions = ACTIONS.map(({ value, label }) => ({ value, label: t(label) }))
  const transitions = TRANSITIONS.map(({ value, label }) => ({ value, label: t(label) }))
  const [pending, setPending] = useState<ProtoAction | null>(null)
  const actionField = useRef<HTMLDivElement>(null)

  function setAction(action: ProtoAction) {
    if (leavesFrame(action) && !leavesFrame(i.action)) return setPending(action)
    onChange(withAction(i, action, i.target))
  }

  const settings = opensOverlay(i.action) ? overlaySettings(i) : null
  const setOverlay = (next: OverlaySettings) => onChange({ ...i, overlay: next })

  /* a backdrop left at its position's default follows the new position's
     (a dropdown opens bare); one set by hand stays. Anchoring a fresh
     overlay opens it just below the trigger, as a dropdown does */
  function setPosition(position: OverlayPosition) {
    if (!settings) return
    const backdrop =
      settings.backdrop === defaultBackdrop(settings.position) ? defaultBackdrop(position) : settings.backdrop
    const next = { ...settings, position, backdrop, offset: position === 'anchor' ? settings.offset : { x: 0, y: 0 } }
    if (position !== 'anchor' || settings.position === 'anchor') return setOverlay(next)
    void triggerHeight().then((height) => setOverlay({ ...next, offset: { x: 0, y: Math.round(height) } }))
  }

  const positions = POSITIONS.map(({ value, label }) => ({ value, label: t(label) }))
  return (
    <fieldset
      disabled={disabled}
      className="flex flex-col rounded-row bg-sub/60 px-2 pt-0.5 pb-2"
      aria-label={t('inspector.interactionN', { n })}
    >
      <PropertyRow label={t('inspector.rowTrigger')}>
        <SelectField
          label={t('inspector.triggerN', { n })}
          value={i.trigger}
          options={triggers}
          onChange={(trigger) => onChange(withTrigger(i, trigger))}
        />
        <IconButton size="sm" variant="danger" aria-label={t('inspector.removeInteractionN', { n })} onClick={onRemove}>
          <TrashIcon size="rail" />
        </IconButton>
      </PropertyRow>
      {shadowed && <p className="mt-1 text-caption text-accent-ink">{t('inspector.usedTrigger')}</p>}
      {i.trigger === 'delay' && (
        <PropertyRow label={t('inspector.rowAfter')}>
          <NumberField
            label={t('inspector.delayN', { n })}
            prefix={<DelayIcon size="rail" />}
            value={i.delay ?? 0}
            unit="ms"
            max={MAX_PROTO_DELAY}
            onCommit={(delay) => onChange({ ...i, delay: Math.round(delay) })}
          />
        </PropertyRow>
      )}
      {i.trigger === 'key' && (
        <PropertyRow label={t('inspector.rowKey')}>
          <TextField
            label={t('inspector.keyN', { n })}
            value={i.key === ' ' ? 'Space' : (i.key ?? '')}
            placeholder="ArrowRight"
            onCommit={(key) => key.trim() && onChange({ ...i, key: key.trim() === 'Space' ? ' ' : key.trim() })}
          />
        </PropertyRow>
      )}
      <Popover
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) setPending(null)
        }}
      >
        <PopoverAnchor asChild>
          <div ref={actionField}>
            <PropertyRow label={t('inspector.rowAction')}>
              <SelectField
                label={t('inspector.actionN', { n })}
                value={pending ?? i.action}
                options={actions}
                onChange={setAction}
              />
            </PropertyRow>
          </div>
        </PopoverAnchor>
        <DestinationPopover
          aria-label={t('inspector.targetFrameN', { n })}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            actionField.current?.querySelector('select')?.focus()
          }}
        >
          {pending && (
            <DestinationList
              source={source}
              onPick={(id) => {
                onChange(withAction(i, pending, id))
                setPending(null)
              }}
            />
          )}
        </DestinationPopover>
      </Popover>
      {leavesFrame(i.action) && i.target && (
        <PrototypeDestination source={source} targetId={i.target} onPick={(target) => onChange({ ...i, target })} />
      )}
      {i.action === 'scroll-to' && (
        <PropertyRow label={t('inspector.rowElement')}>
          <TextField
            label={t('inspector.scrollTargetN', { n })}
            value={i.target ?? ''}
            placeholder="#pricing"
            onCommit={(target) => target.trim() && onChange({ ...i, target: target.trim() })}
          />
        </PropertyRow>
      )}
      {i.action === 'url' && (
        <PropertyRow label={t('inspector.rowUrl')}>
          <TextField
            label={t('inspector.linkN', { n })}
            value={i.target ?? ''}
            placeholder="https://"
            onCommit={(target) => /^https?:\/\/\S+$/i.test(target.trim()) && onChange({ ...i, target: target.trim() })}
          />
        </PropertyRow>
      )}
      {settings && (
        <PropertyRow label={t('inspector.rowPosition')}>
          <SelectField
            label={t('inspector.positionN', { n })}
            value={settings.position}
            options={positions}
            onChange={setPosition}
          />
        </PropertyRow>
      )}
      {settings?.position === 'anchor' && (
        <PropertyRow label={t('inspector.rowOffset')}>
          <NumberField
            label={t('inspector.offsetXN', { n })}
            prefix="X"
            value={settings.offset.x}
            /* no unit: two fields share the row, and design px go without saying */
            unit=""
            min={-MAX_OVERLAY_OFFSET}
            max={MAX_OVERLAY_OFFSET}
            onCommit={(x) => setOverlay({ ...settings, offset: { ...settings.offset, x: Math.round(x) } })}
          />
          <NumberField
            label={t('inspector.offsetYN', { n })}
            prefix="Y"
            value={settings.offset.y}
            /* no unit: two fields share the row, and design px go without saying */
            unit=""
            min={-MAX_OVERLAY_OFFSET}
            max={MAX_OVERLAY_OFFSET}
            onCommit={(y) => setOverlay({ ...settings, offset: { ...settings.offset, y: Math.round(y) } })}
          />
        </PropertyRow>
      )}
      {settings && (
        <PropertyRow label={t('inspector.rowOutside')}>
          <div className="flex flex-1 flex-col gap-1.5 py-1">
            <OverlayCheck
              label={t('inspector.closeOutside')}
              aria={t('inspector.closeOutsideN', { n })}
              checked={settings.closeOutside}
              onChange={(closeOutside) => setOverlay({ ...settings, closeOutside })}
            />
            <OverlayCheck
              label={t('inspector.backdrop')}
              aria={t('inspector.backdropN', { n })}
              checked={settings.backdrop}
              onChange={(backdrop) => setOverlay({ ...settings, backdrop })}
            />
          </div>
        </PropertyRow>
      )}
      {leavesFrame(i.action) && (
        <PropertyRow label={t('inspector.rowMotion')}>
          <SelectField
            label={t('inspector.transitionN', { n })}
            value={i.transition}
            options={transitions}
            onChange={(transition) => onChange({ ...i, transition })}
          />
        </PropertyRow>
      )}
      {leavesFrame(i.action) && i.transition !== 'instant' && (
        <PropertyRow label={t('inspector.rowDuration')}>
          <NumberField
            label={t('inspector.durationN', { n })}
            prefix={<DurationIcon size="rail" />}
            value={i.duration}
            unit="ms"
            max={MAX_PROTO_DURATION}
            onCommit={(duration) => onChange({ ...i, duration: Math.round(duration) })}
          />
        </PropertyRow>
      )}
    </fieldset>
  )
}

function OverlayCheck({
  label,
  aria,
  checked,
  onChange,
}: {
  label: string
  aria: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="relative flex cursor-pointer items-center gap-2 text-caption text-ink-soft">
      <Checkbox aria-label={aria} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}
