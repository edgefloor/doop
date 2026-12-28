import { useMemo, useState, type ReactElement } from 'react'
import type { CanvasPageInfo } from '../../shared/types'
import { useT } from '../lib/i18n'
import { pageDestinations, type PageDestination } from '../lib/pageDestinations'
import { useCanvasFramesIgnoringBoxes } from '../lib/pages'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/command'
import { CheckIcon, FrameIcon } from './ui/icons'
import { fieldVariants } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

/** Keep the page's actual position even in a filtered list. Two pages can share
 * a name, and even an empty page needs a way to tell it from its neighbours. */
export function PageOption({ destination }: { destination: PageDestination }) {
  const t = useT()
  const { page, position, preview, count } = destination
  const context = preview.length ? preview.join(' · ') : t('home.frames', { count })
  return (
    <>
      <span className="w-5 shrink-0 text-right text-caption text-ink-faint tabular-nums">{position}</span>
      <span className="min-w-0 flex-1">
        <bdi className="block font-medium wrap-anywhere">{page.name}</bdi>
        <span className="mt-0.5 block truncate text-caption text-ink-soft" title={context}>
          {context}
        </span>
      </span>
    </>
  )
}

interface PagePickerProps {
  pages: readonly CanvasPageInfo[]
  current: string | null
  label: string
  move?: boolean
  onPick: (id: string) => void
  onClose?: () => void
  children: ReactElement
}

/** The list subscribes only while open. Its query is local, independent of
 * the layer or text Find is following from one page to the next. */
function PageChoices({ pages, current, move, onPick }: Pick<PagePickerProps, 'pages' | 'current' | 'move' | 'onPick'>) {
  const t = useT()
  const frames = useCanvasFramesIgnoringBoxes()
  const [query, setQuery] = useState('')
  const destinations = useMemo(() => pageDestinations(pages, frames, query), [pages, frames, query])
  const prompt = t('panels.pagesSearch')
  return (
    <Command
      label={prompt}
      shouldFilter={false}
      defaultValue={move ? undefined : (current ?? undefined)}
      loop
      className="min-h-0 [&_[data-slot=command-input]]:shrink-0"
    >
      <CommandInput
        placeholder={prompt}
        onValueChange={setQuery}
        className={fieldVariants({ variant: 'bare', inputSize: 'auto' })}
      />
      <CommandList label={t('panels.pagesTitle')} className="overscroll-contain">
        <CommandEmpty>{t('panels.pagesNoMatches')}</CommandEmpty>
        {destinations.map((destination) => {
          const { id } = destination.page
          if (move && id === current) return null
          return (
            <CommandItem
              key={id}
              value={id}
              onSelect={() => onPick(id)}
              aria-current={id === current ? 'page' : undefined}
              className="gap-3 pl-1.5 data-[selected=true]:bg-brand/10"
            >
              <PageOption destination={destination} />
              {id === current ? (
                <CheckIcon size="rail" className="shrink-0 text-brand" />
              ) : destination.preview.length ? (
                <span
                  className="flex items-center gap-1 text-caption text-ink-soft tabular-nums"
                  aria-label={t('home.frames', { count: destination.count })}
                >
                  <FrameIcon size="rail" />
                  {destination.count}
                </span>
              ) : null}
            </CommandItem>
          )
        })}
      </CommandList>
    </Command>
  )
}

export function PagePicker({ children, label, onClose, onPick, ...props }: PagePickerProps) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="flex w-[min(336px,calc(100vw-24px))] flex-col overflow-hidden"
        onKeyDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (!onClose) return
          event.preventDefault()
          onClose()
        }}
      >
        <PageChoices
          {...props}
          onPick={(id) => {
            setOpen(false)
            onPick(id)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
