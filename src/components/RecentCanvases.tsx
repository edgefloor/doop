import { useMemo } from 'react'
import type { CanvasMeta } from '../../shared/types'
import { useRecentCanvasIds } from '../lib/canvasPreferences'
import { useT } from '../lib/i18n'
import { FrameThumb } from './FramePreview'
import { Button } from './ui/button'
import { ClockIcon } from './ui/icons'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

/** Recent is personal viewing history. Other people's edits don't push work out of reach. */
export function RecentCanvases({
  userId,
  canvases,
  locationOf,
  onOpen,
}: {
  userId: string
  canvases: CanvasMeta[]
  locationOf: (canvas: CanvasMeta) => string
  onOpen: (canvas: CanvasMeta) => void
}) {
  const ids = useRecentCanvasIds(userId)
  const t = useT()
  const recent = useMemo(() => {
    const byId = new Map(canvases.map((c) => [c.id, c]))
    const items: CanvasMeta[] = []
    for (const id of ids) {
      const match = byId.get(id)
      if (match) items.push(match)
      if (items.length === 8) break
    }
    return items
  }, [ids, canvases])
  if (!recent.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="bar"
          variant="bare"
          className="shrink-0 gap-2 text-ink-soft max-sm:size-10 max-sm:p-0"
          title={t('home.recentHint')}
        >
          <ClockIcon size={17} />
          <span className="max-sm:sr-only">{t('home.recent')}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuCaption>{t('home.recentHint')}</DropdownMenuCaption>
        {recent.map((canvas) => (
          <DropdownMenuItem key={canvas.id} textValue={canvas.name} onSelect={() => onOpen(canvas)}>
            <FrameThumb frameId={canvas.previewFrameId} fit={canvas.fitPreview} empty={null} />
            <span className="min-w-0">
              <span className="block truncate">{canvas.name}</span>
              <span className="block truncate text-caption text-ink-soft">{locationOf(canvas)}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
