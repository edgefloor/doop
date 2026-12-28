import { useMemo, type ReactNode } from 'react'
import { scopeFromTargets, scopeTargets } from '../../shared/cardScope'
import { isCanvasElementHtml } from '../../shared/canvasPreview'
import { elementIdSelector } from '../../shared/elementId'
import type { OrbitContext, OrbitReference } from '../../shared/orbitContext'
import type { CardScope, CardTarget, ClientCanvas } from '../../shared/types'
import { elementPath, findLayer, layerName, layerTreeOf, readDocument } from '@/lib/layers'
import { isCurrentTarget, versionLabel } from '@/lib/orbitContext'
import { useStore } from '@/lib/store'
import { useT, type PlainMessageKey, type Translate } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { LayerKindIcon } from './LayerKindIcon'
import { Button } from './ui/button'
import { Chip } from './ui/chip'
import { BookOpenIcon, ClockIcon, FrameIcon, ImageIcon, PaletteIcon, XIcon } from './ui/icons'

export function imageFrame(html: string) {
  return /^\s*<img\b[^>]*>\s*$/i.test(html) || (isCanvasElementHtml(html) && /<img\b/i.test(html))
}

export function referenceKey(ref: OrbitReference) {
  if (ref.kind === 'guideline') return 'guideline:' + ref.name
  if (ref.kind === 'version') return 'version:' + ref.frameId + ':' + ref.versionId
  return 'frameId' in ref ? ref.kind + ':' + ref.frameId : ref.kind
}

function missingReference(canvas: ClientCanvas, ref: OrbitReference) {
  if ('frameId' in ref) {
    const frame = canvas.frames.find((f) => f.id === ref.frameId)
    return !frame || frame.demo || (ref.kind === 'image' && Boolean(frame.html) && !/<img\b/i.test(frame.html))
  }
  if (ref.kind === 'guideline') return !canvas.guidelines?.some((g) => g.name === ref.name)
  if (ref.kind === 'brand') return !canvas.guidelines?.length && !canvas.tokens?.length
  return false
}

export function staleContext(canvas: ClientCanvas | null, canvasId: string, context: OrbitContext) {
  return (
    canvas?.id !== canvasId ||
    (context.scope && scopeTargets(context.scope).some((item) => !isCurrentTarget(canvas, item))) ||
    context.references?.some((ref) => missingReference(canvas, ref))
  )
}

function useTarget(target?: CardTarget) {
  const frame = useStore((s) => target && s.canvas?.frames.find((f) => f.id === target.frameId))
  return useMemo(() => {
    if (!frame || !target || frame.demo) return { missing: true }
    if (!target.selector) return { image: imageFrame(frame.html), name: frame.name }
    if (!isCurrentTarget({ frames: [frame] }, target)) return { missing: true, name: frame.name }
    const el = target.elementId && readDocument(frame.html).querySelector(elementIdSelector(target.elementId))
    const node = findLayer(layerTreeOf(frame), el ? elementPath(el) : target.selector)
    return { node, name: node ? layerName(node) : target.selector.split(' > ').at(-1) }
  }, [frame, target])
}

interface ChipProps {
  disabled: boolean
  onRemove: () => void
}

function ContextChip({
  icon,
  name,
  title,
  remove,
  missing,
  disabled,
  onRemove,
}: ChipProps & {
  icon: ReactNode
  name: string
  title?: string
  remove?: string
  missing?: boolean
}) {
  const t = useT()
  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-[85%] shrink-0 items-center gap-1.5 rounded-row bg-surface pr-0.5 pl-2 text-label text-ink-soft shadow-ring phone:h-8',
        missing && 'text-accent-ink',
      )}
      title={missing ? t('panels.orbitStale') : (title ?? name)}
    >
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{missing ? t('panels.orbitMissing', { name }) : name}</span>
      <Button
        variant="bare"
        size="icon-sm"
        className="size-5 rounded-full text-ink-soft phone:size-8"
        aria-label={remove ?? t('panels.promptRemoveAttachment', { name })}
        disabled={disabled}
        onClick={onRemove}
      >
        <XIcon className="size-3" aria-hidden />
      </Button>
    </span>
  )
}

function TargetChip({ target, ...props }: ChipProps & { target: CardTarget }) {
  const t = useT()
  const { node, name, missing, image } = useTarget(target)
  const label = name || target.selector || target.frameId
  return (
    <ContextChip
      {...props}
      name={label}
      missing={missing}
      icon={
        target.selector ? (
          <LayerKindIcon kind={node?.kind ?? 'box'} />
        ) : image ? (
          <ImageIcon size="rail" />
        ) : (
          <FrameIcon size="rail" />
        )
      }
      title={t(target.selector ? 'panels.promptScopedElement' : 'panels.promptScopedFrame', { name: label })}
      remove={t(target.selector ? 'panels.promptRemoveElementScope' : 'panels.promptRemoveFrameScope')}
    />
  )
}

function referenceDetails(item: OrbitReference, label: string | undefined, t: Translate) {
  switch (item.kind) {
    case 'brand':
      return { name: t('panels.orbitBrand'), Icon: PaletteIcon }
    case 'project':
      return { name: t('panels.orbitProject'), Icon: BookOpenIcon }
    case 'organization':
      return { name: t('panels.orbitOrganization'), Icon: BookOpenIcon }
    case 'guideline':
      return { name: label || item.name, Icon: BookOpenIcon }
    case 'version':
      return {
        name: (versionLabel(item) ?? item.versionId.slice(0, 8)) + ' · ' + (label || item.frameId),
        Icon: ClockIcon,
      }
    case 'frame':
      return { name: label || item.frameId, Icon: FrameIcon }
    case 'image':
      return { name: label || item.frameId, Icon: ImageIcon }
  }
}

function ReferenceChip({ item, ...props }: ChipProps & { item: OrbitReference }) {
  const t = useT()
  const missing = useStore((s) => !s.canvas || missingReference(s.canvas, item))
  const label = useStore((s) =>
    'frameId' in item
      ? s.canvas?.frames.find((f) => f.id === item.frameId)?.name
      : item.kind === 'guideline'
        ? s.canvas?.guidelines?.find((g) => g.name === item.name)?.title
        : undefined,
  )
  const { name, Icon } = referenceDetails(item, label, t)
  return (
    <ContextChip
      {...props}
      icon={<Icon size="rail" />}
      name={item.kind === 'version' ? name : t('panels.orbitReference', { name })}
      title={t('panels.orbitReference', { name })}
      missing={missing}
      remove={t('panels.promptRemoveAttachment', { name })}
    />
  )
}

export function OrbitChips({
  context,
  setContext,
  disabled,
}: {
  context: OrbitContext
  setContext: (next: OrbitContext) => void
  disabled: boolean
}) {
  const { scope, references = [] } = context
  const targets = useMemo(() => (scope ? scopeTargets(scope) : []), [scope])
  return (
    <div
      className={cn(
        'absolute inset-x-0 bottom-full flex gap-1.5 overflow-x-auto overscroll-contain rounded-t-card bg-surface px-2.5 pt-2 pb-1 [scrollbar-width:none] phone:static phone:px-0.5 phone:py-0.5',
        targets.length + references.length === 2 && '[&>span]:max-w-[calc(50%-3px)]',
      )}
    >
      {targets.map((target, index) => (
        <TargetChip
          key={JSON.stringify(target)}
          target={target}
          disabled={disabled}
          onRemove={() => setContext({ ...context, scope: scopeFromTargets(targets.filter((_, i) => i !== index)) })}
        />
      ))}
      {references.map((item) => (
        <ReferenceChip
          key={referenceKey(item)}
          item={item}
          disabled={disabled}
          onRemove={() => setContext({ ...context, references: references.filter((ref) => ref !== item) })}
        />
      ))}
    </div>
  )
}

const suggestions = {
  blank: ['panels.orbitLanding', 'panels.orbitDashboard'],
  frame: ['panels.orbitSpacing', 'panels.orbitMobile'],
  button: ['panels.orbitButton', 'panels.orbitStates'],
  text: ['panels.orbitShorten', 'panels.orbitText'],
  multiple: ['panels.orbitAlign', 'panels.orbitMatch'],
  image: ['panels.orbitCrop', 'panels.orbitAlt'],
} satisfies Record<string, PlainMessageKey[]>

function suggestionKind(scope: CardScope | undefined, { node, image }: ReturnType<typeof useTarget>) {
  if (!scope) return 'blank'
  if (scope.additionalTargets?.length) return 'multiple'
  if (image || node?.kind === 'image') return 'image'
  if (node?.tag === 'button') return 'button'
  return node?.kind === 'text' ? 'text' : 'frame'
}

export function OrbitSuggestions({
  scope,
  disabled,
  onInsert,
}: {
  scope?: CardScope
  disabled: boolean
  onInsert: (text: string) => void
}) {
  const t = useT()
  const target = useTarget(scope?.additionalTargets?.length ? undefined : scope)
  const kind = suggestionKind(scope, target)
  return (
    <div key={kind} className="grid grid-cols-[auto_auto] gap-1.5 p-0.5">
      {/* Reserve two lines so a shorter suggestion does not move the chat on selection. */}
      {suggestions[kind].map((key) => (
        <Chip
          key={key}
          className="h-auto min-h-10 min-w-0 justify-center rounded-control px-1.5 py-1 text-center text-caption text-balance whitespace-normal [overflow-wrap:anywhere] opacity-100 disabled:opacity-50 phone:min-h-9"
          disabled={disabled}
          onClick={() => onInsert(t(key))}
        >
          {t(key)}
        </Chip>
      ))}
    </div>
  )
}
