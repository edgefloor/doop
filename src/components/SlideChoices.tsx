import { useEffect, useRef } from 'react'
import type { Frame } from '../../shared/types'
import { useT } from '@/lib/i18n'
import { FrameThumb } from './FramePreview'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from './ui/dropdown-menu'
import { EyeClosedIcon, ImageIcon } from './ui/icons'

/** The sender's opening slide and the viewer's jump menu share one numbered
 * list. A missing position reveals neither a name nor a preview request. */
export function SlideChoices({
  slides,
  ids,
  current,
  onPick,
}: {
  slides: readonly Frame[]
  ids: readonly string[]
  current: string
  onPick: (id: string) => void
}) {
  const t = useT()
  const group = useRef<HTMLDivElement>(null)
  // Open at the current slide even near the end of a long deck. Once the
  // menu is open, a live change must not take focus away from the reviewer.
  useEffect(() => {
    const currentRow = group.current?.querySelector<HTMLElement>('[aria-checked=true]')
    if (!currentRow) return
    const reveal = requestAnimationFrame(() => {
      currentRow.focus({ preventScroll: true })
      currentRow.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(reveal)
  }, [])
  const byId = new Map(slides.map((slide) => [slide.id, slide]))
  return (
    <DropdownMenuRadioGroup ref={group} value={current}>
      {ids.map((id, index) => {
        const slide = byId.get(id)
        const label = slide ? slide.name || t('panels.exportUntitled') : t('panels.presentationUnavailable')
        return (
          <DropdownMenuRadioItem
            key={id}
            value={id}
            disabled={!slide}
            className="min-h-12 data-[state=checked]:bg-sub"
            data-proto-jump={slide?.id}
            textValue={label}
            onSelect={() => onPick(id)}
          >
            <span className="w-5 shrink-0 text-right text-label text-ink-soft tabular-nums">{index + 1}</span>
            {slide ? (
              <FrameThumb
                frameId={slide.id}
                revision={slide.updatedAt}
                fit
                className="grid-cols-1 grid-rows-1"
                unavailable={<ImageIcon size="rail" />}
              />
            ) : (
              <span className="grid h-10 w-16 shrink-0 place-items-center rounded-row border border-dashed border-line">
                <EyeClosedIcon size="rail" />
              </span>
            )}
            <span className="line-clamp-2 wrap-anywhere">{label}</span>
          </DropdownMenuRadioItem>
        )
      })}
    </DropdownMenuRadioGroup>
  )
}
