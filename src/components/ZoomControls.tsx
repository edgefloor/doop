import { useState, type RefObject } from 'react'
import { actionById, runAction } from '../lib/actions/registry'
import { comparisonIds } from '../lib/frameComparison'
import { useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { useCanvasLayout } from '../hooks/use-mobile'
import { ALT_KEY, MOD_KEY } from '../lib/keys'
import { parseZoomPercent } from '../lib/viewOptions'
import { MenuHint } from './ui/menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { Toolbar, ToolbarButton, ToolbarControl, ToolbarDivider } from './ui/toolbar'
import { Input } from './ui/input'
import { ArrowLeftIcon, ChevronDownIcon, FullScreenIcon, MinusIcon, PanelsDockedIcon, PlusIcon } from './ui/icons'
import { useT } from '../lib/i18n'

/* The zoom pill in the open canvas: step out, the current
   level, step in. The level doubles as the trigger of a menu with the preset
   zooms, a field to type one, the fits and what the canvas draws over the
   frames. The Stage writes the percentage into `labelRef` straight
   from its viewport subscription, so pan/zoom never re-renders this. */
export function ZoomControls({
  labelRef,
  onZoomIn,
  onZoomOut,
  onZoomTo,
  onFit,
  onFitSelection,
}: {
  labelRef: RefObject<HTMLSpanElement | null>
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomTo: (zoom: number) => void
  onFit: () => void
  onFitSelection: () => void
}) {
  const t = useT()
  const isPhone = useCanvasLayout() === 'phone'
  const compare = useStore(comparisonIds)
  const again = useStore((s) => s.selectedIds.length === 1)
  const compareLabel = t(again ? 'stage.compareAgain' : 'stage.compareFrames')
  const openComparison = () => runAction(actionById('compare-frames'))
  const canReturn = useStore((s) => !!s.findOrigin)
  const returnFromFind = useStore((s) => s.returnFromFind)
  const hasSelection = useStore((s) => s.selectedIds.length > 0)
  const rulers = useStore((s) => s.rulers)
  const toggleRulers = useStore((s) => s.toggleRulers)
  const viewOptions = useStore((s) => s.viewOptions)
  const toggleViewOption = useStore((s) => s.toggleViewOption)
  const [open, setOpen] = useState(false)
  /* the typed level, seeded with the current one each time the menu opens */
  const [draft, setDraft] = useState('')
  function onOpenChange(next: boolean) {
    if (next) setDraft(`${Math.round(useCamera.getState().viewport.zoom * 100)}%`)
    setOpen(next)
  }
  function applyDraft() {
    const zoom = parseZoomPercent(draft)
    if (zoom === null) return
    onZoomTo(zoom)
    setOpen(false)
  }
  /* phones have no room for shortcut hints, and no keyboard to use them */
  const hint = (keys: string) => !isPhone && <MenuHint>{keys}</MenuHint>

  return (
    <Toolbar
      aria-label={t('canvas.toolZoom')}
      className="h-9 shrink-0 px-1 py-0 phone:h-10 phone:[&_button]:h-8 phone:[&_button]:min-w-8 max-[360px]:[&_button]:min-w-7"
    >
      {compare && !isPhone && (
        <>
          <ToolbarButton
            aria-label={compareLabel}
            title={compareLabel + ' ⇧3'}
            onClick={openComparison}
            className="flex w-auto gap-1.5 px-2 font-medium text-ink"
          >
            <PanelsDockedIcon />
            <span className="max-lg:hidden">{t(again ? 'stage.compareAgain' : 'stage.compareShort')}</span>
          </ToolbarButton>
          <ToolbarDivider />
        </>
      )}
      {canReturn && !isPhone && (
        <>
          <ToolbarControl label={`${t('actions.returnFromFind')} ⇧0`} side="top" onClick={returnFromFind}>
            <ArrowLeftIcon />
          </ToolbarControl>
          <ToolbarDivider />
        </>
      )}
      {/* − and + are clicked in quick runs to step the zoom (1.25× a click), which
          PostHog would count as rage clicks: `ph-no-rageclick` keeps them out of
          that signal, while each click still reaches autocapture */}
      <ToolbarButton aria-label={t('canvas.zoomOut')} className="ph-no-rageclick" onClick={onZoomOut}>
        <MinusIcon />
      </ToolbarButton>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <ToolbarButton
            aria-label={t('canvas.zoomLevel')}
            className="flex w-auto items-center justify-center gap-1 px-1.5 font-mono text-label text-ink tabular-nums data-[state=open]:bg-paper-deep max-[360px]:px-1"
          >
            {/* Keep the changing digits off the tiles shared by the floating controls. */}
            <span ref={labelRef} className="will-change-transform">
              100%
            </span>
            <ChevronDownIcon className="size-3! text-ink-faint max-[360px]:hidden" />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={isPhone ? 'bottom' : 'top'}
          align={isPhone ? 'start' : 'end'}
          width="md"
          className="phone:[&_[role=menuitem]]:min-h-10"
        >
          <div className="p-1.5">
            <Input
              variant="mono"
              inputSize="sm"
              aria-label={t('canvas.zoomLevel')}
              value={draft}
              autoFocus={!isPhone}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                /* the menu's own keys (typeahead, arrows) stay out of the
                   field; Esc still closes the menu */
                if (e.key !== 'Escape') e.stopPropagation()
                if (e.key === 'Enter') applyDraft()
              }}
            />
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onZoomIn}>
            {t('canvas.zoomIn')}
            {hint(`${MOD_KEY}+`)}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onZoomOut}>
            {t('canvas.zoomOut')}
            {hint(`${MOD_KEY}−`)}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {canReturn && (
            <DropdownMenuItem onSelect={returnFromFind}>
              {t('actions.returnFromFind')}
              {hint('⇧0')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onFit}>
            {t('canvas.zoomToFit')}
            {hint('⇧1')}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!hasSelection} onSelect={onFitSelection}>
            {t('canvas.zoomToSelection')}
            {hint('⇧2')}
          </DropdownMenuItem>
          {compare && isPhone && <DropdownMenuItem onSelect={openComparison}>{compareLabel}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => onZoomTo(0.5)}>{t('canvas.zoomTo', { percent: 50 })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onZoomTo(1)}>
            {t('canvas.zoomTo', { percent: 100 })}
            {hint(`${MOD_KEY}0`)}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onZoomTo(2)}>{t('canvas.zoomTo', { percent: 200 })}</DropdownMenuItem>
          {/* phones show no rulers, so there is nothing to toggle there */}
          {!isPhone && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleRulers}>
                {rulers ? t('canvas.hideRulers') : t('canvas.showRulers')}
                {hint('⇧R')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => toggleViewOption('pixelGrid')}>
                {viewOptions.pixelGrid ? t('canvas.hidePixelGrid') : t('canvas.showPixelGrid')}
                {hint("⇧'")}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => toggleViewOption('printGuides')}>
            {viewOptions.printGuides ? t('canvas.hidePrintGuides') : t('canvas.showPrintGuides')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => toggleViewOption('cursors')}>
            {viewOptions.cursors ? t('canvas.hideCursors') : t('canvas.showCursors')}
            {hint(`${MOD_KEY}${ALT_KEY}\\`)}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => toggleViewOption('comments')}>
            {viewOptions.comments ? t('canvas.hideComments') : t('canvas.showComments')}
            {hint('⇧C')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolbarButton aria-label={t('canvas.zoomIn')} className="ph-no-rageclick" onClick={onZoomIn}>
        <PlusIcon />
      </ToolbarButton>
      {!isPhone && (
        <>
          <ToolbarDivider />
          <ToolbarButton aria-label={t('canvas.zoomToFit')} title={t('canvas.zoomToFit')} onClick={onFit}>
            <FullScreenIcon />
          </ToolbarButton>
        </>
      )}
    </Toolbar>
  )
}
