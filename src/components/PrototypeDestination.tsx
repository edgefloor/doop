import { useEffect, useState, type ComponentProps } from 'react'
import { readingOrder } from '../../shared/frameOrder'
import { canvasPages, framePageId } from '../../shared/pages'
import type { ClientCanvas, Frame } from '../../shared/types'
import { useT } from '../lib/i18n'
import { usePrototypeFocus } from '../lib/prototypeFocus'
import { FrameThumb } from './FramePreview'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/command'
import { CheckIcon, ChevronDownIcon, ImageIcon, UnlinkIcon } from './ui/icons'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Pressable } from './ui/pressable'

/** Keep the whole canvas addressable, even a destination on an unloaded page.
 * The ordinal distinguishes two screens with the same name on the same page. */
export function prototypeTargets(canvas: ClientCanvas, sourceId: string) {
  const pages = canvasPages(canvas)
  const grouped = new Map<string, Frame[]>()
  for (const frame of canvas.frames) {
    const id = framePageId(canvas, frame)
    const group = grouped.get(id)
    if (group) group.push(frame)
    else grouped.set(id, [frame])
  }
  const here = canvas.frames.find((f) => f.id === sourceId)
  const current = here && framePageId(canvas, here)
  return [...pages]
    .sort((a, b) => Number(b.id === current) - Number(a.id === current))
    .flatMap((page) => {
      const frames = readingOrder(grouped.get(page.id) ?? [])
      return frames.map((frame, i) => ({ frame, page: page.name, number: i + 1 }))
    })
}

export interface LinkSource {
  frameId: string
  selector: string
  index: number
  targets: ReturnType<typeof prototypeTargets>
}

function useDestinationPreview({ frameId, selector, index }: LinkSource, targetId?: string) {
  useEffect(() => {
    if (!targetId) return
    const focus = { frameId, selector, index, targetId }
    usePrototypeFocus.setState(focus, true)
    return () => {
      if (usePrototypeFocus.getState() === focus) usePrototypeFocus.setState(null, true)
    }
  }, [frameId, selector, index, targetId])
}

function DestinationThumb({ frame, compact }: { frame: Frame; compact?: boolean }) {
  return (
    <FrameThumb
      frameId={frame.id}
      revision={frame.updatedAt}
      fit
      unavailable={<ImageIcon size="rail" />}
      className={compact ? 'h-9 w-12 grid-cols-1 grid-rows-1' : 'grid-cols-1 grid-rows-1'}
    />
  )
}

function FrameName({ frame, page, number }: { frame: Frame; page: string; number: number }) {
  const t = useT()
  return (
    <span className="min-w-0 flex-1">
      <bdi className="block truncate font-medium">{frame.name || t('panels.exportUntitled')}</bdi>
      <span className="block truncate text-caption text-ink-soft">
        <bdi>{page}</bdi> · <span className="tabular-nums">{number}</span>
        {frame.hidden && ` · ${t('panels.exportHidden')}`}
      </span>
    </span>
  )
}

/** Radix hears Escape during capture. Stop it there so the canvas does not
 * also unpick the source. Keep a long list scrollable under its search box. */
export function DestinationPopover(props: ComponentProps<typeof PopoverContent>) {
  return (
    <PopoverContent
      align="end"
      className="flex flex-col"
      onEscapeKeyDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onOpenAutoFocus={(e) => {
        const input =
          e.currentTarget instanceof HTMLElement && e.currentTarget.querySelector<HTMLInputElement>('[role="combobox"]')
        if (input) {
          e.preventDefault()
          input.focus()
        }
      }}
      {...props}
    />
  )
}

/** A hovered row or arrow-key pick previews the destination on the board.
 * Only committing a choice changes the interaction. */
export function DestinationList({
  source,
  current,
  onPick,
}: {
  source: LinkSource
  current?: string
  onPick: (id: string) => void
}) {
  const t = useT()
  const choices = source.targets.filter(({ frame }) => frame.id !== source.frameId)
  const [active, setActive] = useState(() => choices.find(({ frame }) => frame.id === current)?.frame.id ?? '')
  useDestinationPreview(source, active)
  if (!choices.length) return <p className="p-3 text-label text-ink-soft">{t('inspector.addAnotherFrame')}</p>
  return (
    <Command loop value={active} onValueChange={setActive} className="min-h-0 [&_[data-slot=command-input]]:shrink-0">
      <CommandInput placeholder={t('inspector.findDestination')} aria-label={t('inspector.findDestination')} />
      <CommandList>
        <CommandEmpty>{t('inspector.noDestination')}</CommandEmpty>
        {choices.map(({ frame, page, number }) => (
          <CommandItem
            key={frame.id}
            value={frame.id}
            keywords={[frame.name, page, String(number)]}
            onSelect={() => onPick(frame.id)}
            title={frame.name}
          >
            <DestinationThumb frame={frame} />
            <FrameName frame={frame} page={page} number={number} />
            {frame.id === current && <CheckIcon size="rail" className="flex-none text-brand" />}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
}

export function PrototypeDestination({
  source,
  targetId,
  onPick,
}: {
  source: LinkSource
  targetId: string
  onPick: (id: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const target = source.targets.find(({ frame }) => frame.id === targetId)
  useDestinationPreview(source, !open && (hovered || focused) ? targetId : undefined)
  const label = t('inspector.targetFrameN', { n: source.index + 1 })
  const name = target ? target.frame.name : t('inspector.missingFrame', { id: targetId })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Pressable
          layout="inline"
          className="mt-1.5 w-full gap-2 rounded-row bg-surface p-1.5 text-label shadow-ring hover:shadow-ring-hover"
          aria-label={label}
          aria-description={name}
          title={name}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        >
          {target ? (
            <>
              <DestinationThumb frame={target.frame} compact />
              <FrameName {...target} />
            </>
          ) : (
            <>
              <UnlinkIcon size="rail" className="ml-1 shrink-0 text-accent-ink" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-accent-ink">{name}</span>
                <span className="block text-caption text-ink-soft">{t('inspector.replaceDestination')}</span>
              </span>
            </>
          )}
          <ChevronDownIcon size="rail" className="flex-none text-ink-soft" />
        </Pressable>
      </PopoverTrigger>
      <DestinationPopover aria-label={label}>
        <DestinationList
          source={source}
          current={targetId}
          onPick={(id) => {
            setOpen(false)
            if (id !== targetId) onPick(id)
          }}
        />
      </DestinationPopover>
    </Popover>
  )
}
