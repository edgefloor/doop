import { useRef } from 'react'
import type { Frame } from '../../shared/types'
import { MAX_PDF_FRAMES } from '../../shared/pdfLimits'
import { useT } from '@/lib/i18n'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { MenuButton } from './ui/menu-button'
import { FrameThumb } from './FramePreview'

/** A page number doubles as a direct move, even from the last page to the cover.
 * The menu shows only the pages that will reach the recipient. */
export function PdfPageMenu({
  presentation = false,
  pages,
  index,
  onMove,
}: {
  presentation?: boolean
  pages: Frame[]
  index: number
  onMove: (frame: Frame, target: Frame) => void
}) {
  const t = useT()
  const trigger = useRef<HTMLButtonElement>(null)
  const frame = pages[index]!
  const moveLabel = t(presentation ? 'panels.presentationMove' : 'panels.exportMoveToPage')
  const page = t(presentation ? 'panels.presentationSlide' : 'panels.exportPageNumber', { number: index + 1 })
  if (pages.length === 1 || pages.length > MAX_PDF_FRAMES) {
    return <span className="px-1.5 text-label text-ink-soft tabular-nums">{page}</span>
  }
  const name = frame.name || t('panels.exportUntitled')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <MenuButton
          ref={trigger}
          variant="quiet"
          title={moveLabel}
          aria-label={t('panels.exportMoveFrame', { name, page })}
          className="h-8 tabular-nums data-[state=open]:bg-paper-deep phone:h-11"
        >
          {page}
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        width="lg"
        className="max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))]"
        onCloseAutoFocus={() => trigger.current?.scrollIntoView({ block: 'nearest' })}
      >
        <DropdownMenuCaption>{moveLabel}</DropdownMenuCaption>
        <DropdownMenuRadioGroup
          value={frame.id}
          onValueChange={(id) => {
            const target = pages.find((item) => item.id === id)
            if (target && target !== frame) onMove(frame, target)
          }}
        >
          <PageChoices pages={pages} />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Only the open menu builds a second list of thumbnails. */
function PageChoices({ pages }: { pages: Frame[] }) {
  const t = useT()
  return pages.map((item, position) => (
    <DropdownMenuRadioItem key={item.id} value={item.id} className="phone:min-h-11">
      <span className="w-5 shrink-0 text-right font-mono text-label text-ink-soft">{position + 1}</span>
      <FrameThumb frameId={item.id} revision={item.updatedAt} fit size="xs" className="grid-cols-1 grid-rows-1" />
      <span className="truncate">{item.name || t('panels.exportUntitled')}</span>
    </DropdownMenuRadioItem>
  ))
}
