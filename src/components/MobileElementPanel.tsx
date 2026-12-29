import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Frame } from '../../shared/types'
import { useMobileDetail } from '../hooks/use-mobile-detail'
import { rgbToHex } from '../lib/cssValues'
import { editorSession } from '../lib/editorSession'
import type { ElementInfo, StylePatch } from '../lib/frameBridge'
import { undo, redo } from '../lib/history'
import { subscribeHistory } from '../lib/history/push'
import { useT } from '../lib/i18n'
import { linkedLayers } from '../lib/layerTargets'
import { ancestorsOf, findLayer, layerName, layerTreeOf, type LayerNode } from '../lib/layers'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { fillOf, fillPatch, PickedDesign } from './ElementPanel'
import { textColor, textPicker } from './TextContrast'
import { LayerKindIcon } from './LayerKindIcon'
import { MobileLabel } from './MobileLabel'
import { MobileTypeControls } from './MobileTypeControls'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { IconButton } from './ui/icon-button'
import { ArrowLeftIcon, ArrowUpIcon, ChevronDownIcon, RedoIcon, SlidersIcon, UndoIcon } from './ui/icons'
import { Pressable } from './ui/pressable'
import { ColorField, ColorPicker, NumberField } from './ui/property-field'
import { Segmented, SegmentedItem } from './ui/segmented'

function useHistoryAvailable(direction: 'undo' | 'redo') {
  return useSyncExternalStore(subscribeHistory, () => {
    const history = editorSession().history
    return history.draft?.[direction] ?? (!history.busy && history[direction].length > 0)
  })
}

function HistoryButtons() {
  const t = useT()
  const canUndo = useHistoryAvailable('undo')
  const canRedo = useHistoryAvailable('redo')
  return (
    <>
      <IconButton
        className="size-11"
        aria-label={t('actions.undo')}
        disabled={!canUndo}
        onClick={() => canEditOpenCanvas(useStore.getState()) && void undo()}
      >
        <UndoIcon size={19} />
      </IconButton>
      <IconButton
        className="size-11"
        aria-label={t('actions.redo')}
        disabled={!canRedo}
        onClick={() => canEditOpenCanvas(useStore.getState()) && void redo()}
      >
        <RedoIcon size={19} />
      </IconButton>
    </>
  )
}

function LayerPicker({ frame, node, parent }: { frame: Frame; node: LayerNode; parent?: LayerNode }) {
  const t = useT()
  const children = useMemo(() => node.children.filter((child) => !child.hidden && !child.locked), [node])
  const name = layerName(node)
  function pick(layer: LayerNode) {
    useStore.getState().pickElement({ frameId: frame.id, selector: layer.selector }, true)
  }
  const title = (
    <>
      <LayerKindIcon kind={node.kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-copy font-medium text-ink">{name}</span>
        <span className="block truncate text-caption text-ink-soft">
          {t('inspector.inParent', { parent: parent ? layerName(parent) : frame.name })}
        </span>
      </span>
    </>
  )
  const style = 'flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-ink-soft'
  if (!parent && !children.length) return <div className={style}>{title}</div>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Pressable className={cn(style, 'active:bg-sub')} aria-label={t('canvas.chooseLayer')}>
          {title}
          <ChevronDownIcon />
        </Pressable>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" width="lg" onEscapeKeyDown={(e) => e.stopPropagation()}>
        {parent && (
          <DropdownMenuItem className="min-h-11" onSelect={() => pick(parent)}>
            <ArrowUpIcon />
            <span className="truncate">{layerName(parent)}</span>
            <span className="ml-auto text-caption text-ink-soft">{t('inspector.selectParent')}</span>
          </DropdownMenuItem>
        )}
        {children.map((child) => (
          <DropdownMenuItem key={child.selector} className="min-h-11" onSelect={() => pick(child)}>
            <LayerKindIcon kind={child.kind} />
            <span className="truncate">{layerName(child)}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function MobileElementPanel({
  frame,
  selector,
  expanded,
  onExpand,
}: {
  frame: Frame
  selector: string
  expanded: boolean
  onExpand: (expanded: boolean) => void
}) {
  const t = useT()
  const root = useRef<HTMLElement>(null)
  const picks = useMemo(() => [selector], [selector])
  const tree = layerTreeOf(frame)
  const node = useMemo(() => findLayer(tree, selector), [tree, selector])
  const parents = useMemo(() => ancestorsOf(tree, selector) ?? [], [tree, selector])
  const waiting = useStore((s) => !!s.streams[frame.id])
  const writer = useStore((s) => s.canvas?.propertyWriter)
  const guarded = !!writer && !!linkedLayers(frame, picks)
  const locked =
    frame.locked || frame.hidden || node?.locked || node?.hidden || parents.some((n) => n.locked || n.hidden)
  useMobileDetail(root, frame.id, frame.html, selector, expanded)
  return (
    <section
      ref={root}
      aria-label={t('canvas.inspectElement')}
      className={cn(
        'pointer-events-auto absolute inset-x-2 z-[36] mx-auto flex max-w-[410px] flex-col rounded-panel bg-surface shadow-pop',
        expanded
          ? 'bottom-[calc(8px+var(--keyboard-inset,0px)+env(safe-area-inset-bottom))] max-h-[min(60dvh,max(116px,calc(var(--app-height)-154px)))]'
          : 'bottom-[calc(64px+env(safe-area-inset-bottom))] data-above:bottom-auto data-above:top-[52px]',
      )}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && expanded && !e.defaultPrevented) {
          e.stopPropagation()
          onExpand(false)
        }
      }}
    >
      <div className="flex shrink-0 items-center p-1.5">
        {node ? (
          <LayerPicker frame={frame} node={node} parent={parents.at(-1)} />
        ) : (
          <span className="min-w-0 flex-1 truncate px-2 text-body">{selector}</span>
        )}
        <HistoryButtons />
        <Button
          variant={expanded ? 'bare' : 'primary'}
          className="ml-1 h-11 px-3"
          aria-expanded={expanded}
          onClick={() => onExpand(!expanded)}
        >
          {!expanded && <SlidersIcon className="max-[360px]:hidden" />}
          {expanded ? t('stage.done') : t('canvas.editLayer')}
        </Button>
      </div>
      {expanded && (
        <div
          key={frame.id + ':' + selector}
          className="min-h-0 overflow-y-auto overscroll-contain border-t border-line-soft p-3 text-body text-ink-soft"
        >
          {locked || waiting || !node ? (
            <p>{t('inspector.layerNotEditable')}</p>
          ) : (
            <PickedDesign frame={frame} picks={picks} guarded={guarded} single={{ node, Controls: MobileProperties }} />
          )}
        </div>
      )}
    </section>
  )
}

const touchField = 'h-11 min-h-11 [&_input]:text-heading'

function MobileProperties({
  frame,
  node,
  info,
  apply,
  canFill,
}: {
  frame: Frame
  node: LayerNode
  info: ElementInfo
  apply: (patch: StylePatch) => void
  canFill: boolean
}) {
  const t = useT()
  const [appearance, setAppearance] = useState(node.children.length > 0)
  const [picker, setPicker] = useState(false)
  const text = info.hasText && !appearance
  const { fill, fillAlpha } = fillOf(info)
  const mixed = text && info.textMixed?.color
  const color = text ? (mixed ? null : rgbToHex(info.color, true)) : fillAlpha ? fill : null
  const label = text ? t('canvas.textColor') : t('inspector.fillColor')
  const commitColor = (value: string | null) =>
    apply(text ? { color: textColor(info, value) } : fillPatch(info, value, fillAlpha || 1))
  if (picker && (text || canFill))
    return (
      <div className="grid gap-2 [&_[data-field]]:h-11 [&_input]:text-heading [&_[role=combobox]]:h-11 [&_.fill-picker]:h-32! [&_.react-colorful__hue]:h-5!">
        <Button variant="bare" className="h-11 justify-self-start" onClick={() => setPicker(false)}>
          <ArrowLeftIcon />
          {label}
        </Button>
        <ColorPicker
          color={color ?? '#ffffff'}
          onChange={commitColor}
          commitOnEnd
          {...(text && textPicker(info, (color) => apply({ color })))}
        />
      </div>
    )
  return (
    <div className="grid gap-2">
      {info.hasText && (
        <Segmented
          value={text ? 'text' : 'appearance'}
          aria-label={t('canvas.inspectElement')}
          onValueChange={(tab) => setAppearance(tab === 'appearance')}
        >
          <SegmentedItem value="text" className="h-10 sm:flex-1">
            {t('inspector.sectionText')}
          </SegmentedItem>
          <SegmentedItem value="appearance" className="h-10 sm:flex-1">
            {t('inspector.sectionAppearance')}
          </SegmentedItem>
        </Segmented>
      )}
      {text && node.kind === 'text' && !node.internal && !node.component && (
        <MobileLabel frame={frame} selector={node.selector} />
      )}
      {text && <MobileTypeControls info={info} apply={apply} />}
      {(text || canFill) && (
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 flex-1">{label}</span>
          <ColorField
            key={label}
            value={color}
            mixed={mixed}
            label={label}
            placeholder={mixed ? t('inspector.mixed') : undefined}
            className={cn(touchField, 'max-w-48 basis-36 pl-0')}
            swatch={
              <IconButton className="size-11" aria-label={t('inspector.pickColor')} onClick={() => setPicker(true)}>
                <span
                  className="size-7 rounded-row inset-ring inset-ring-line"
                  style={{ backgroundColor: color ?? 'transparent' }}
                />
              </IconButton>
            }
            onCommit={commitColor}
          />
        </div>
      )}
      {!text && (
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1">
            {t('inspector.rowOpacity')}
            <NumberField
              className={touchField}
              unit="%"
              label={t('inspector.elementOpacity')}
              max={100}
              value={Math.round((info.opacity ?? 1) * 100)}
              onCommit={(v) => apply({ opacity: String(v / 100) })}
            />
          </div>
          {!info.vector && (
            <div className="grid gap-1">
              {t('inspector.rowRadius')}
              <NumberField
                className={touchField}
                unit="px"
                label={t('inspector.cornerRadius')}
                value={info.borderRadius}
                onCommit={(v) => apply({ 'border-radius': v + 'px' })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
