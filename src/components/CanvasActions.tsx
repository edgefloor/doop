import { useState, type ComponentType } from 'react'
import { PRESENT_SHORTCUT_HINT } from '../lib/keys'
import { navigate } from '../lib/navigate'
import { useStore } from '../lib/store'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { BarDivider, barIconBtn, barPillBtn, barPillIconBtn } from './TopBar'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { GearIcon, LayersIcon, MoreHorizontalIcon, PrototypeModeIcon, type IconProps } from './ui/icons'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './ui/sheet'
import { Tooltip } from './ui/tooltip'

/** One of the canvas bar's actions. CanvasPage lists the ones the person has,
 *  once, and each layout draws that list its own way: the pills in a wide
 *  window, the ••• menu in a narrow one, the sheet on a phone. */
export interface CanvasAction {
  id: 'import' | 'export' | 'share' | 'present'
  Icon: ComponentType<IconProps>
  label: string
  /** the bar button's longer description, on hover */
  title?: string
  disabled?: boolean
  run: () => void
}

/** File actions live with the document. Sharing and playback stay together. */
export function CanvasActionGroup({ actions, group }: { actions: CanvasAction[]; group: 'files' | 'sharing' }) {
  const items = actions.filter(({ id }) => (id === 'import' || id === 'export') === (group === 'files'))
  if (!items.length) return null
  return (
    <>
      {group === 'files' && <BarDivider />}
      {items.map((action) =>
        action.id === 'present' ? (
          <PlayButton key={action.id} action={action} />
        ) : (
          <PillButton key={action.id} action={action} />
        ),
      )}
    </>
  )
}

function PillButton({ action: { id, Icon, label, title, run } }: { action: CanvasAction }) {
  return (
    <Button
      variant="bare"
      className={cn(barPillBtn, id !== 'share' && 'max-xl:size-[30px] max-xl:p-0')}
      onClick={run}
      title={title ?? label}
    >
      <Icon className="size-3.5" />
      <span className={id !== 'share' ? 'max-xl:sr-only' : undefined}>{label}</span>
    </Button>
  )
}

function PlayButton({ action: { Icon, label, disabled, run } }: { action: CanvasAction }) {
  const t = useT()
  return (
    <Tooltip label={disabled ? label : `${label} · ${PRESENT_SHORTCUT_HINT}`} side="bottom">
      <span className="inline-flex">
        <Button
          variant="bare"
          size="icon-sm"
          className={barPillIconBtn}
          aria-label={t('canvas.presentPrototypeLabel')}
          disabled={disabled}
          onClick={run}
        >
          <Icon className="size-3.5" />
        </Button>
      </span>
    </Tooltip>
  )
}

/** A narrow window: the same actions folded into the bar's ••• menu. */
export function CanvasActionsMenu({ actions, docked }: { actions: CanvasAction[]; docked: boolean }) {
  const t = useT()
  return (
    <DropdownMenu>
      <Tooltip label={t('canvas.canvasActions')} side="bottom" align="end">
        <DropdownMenuTrigger asChild>
          <Button
            variant={docked ? 'bare' : 'ghost'}
            size={docked ? 'icon-sm' : 'icon'}
            className={docked ? barPillIconBtn : barIconBtn}
            aria-label={t('canvas.canvasActions')}
          >
            <MoreHorizontalIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="end" width="sm">
        {actions.map(({ id, Icon, label, disabled, run }) => (
          <DropdownMenuItem key={id} disabled={disabled} onSelect={run}>
            <Icon size="rail" />
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const sheetRow = 'h-auto min-h-12 justify-start gap-3 px-3 py-2 text-left whitespace-normal text-copy text-ink'

/** A phone: a sheet with the same actions, and what the desktop keeps in its
 *  rails and tool strip (Layers, Prototype mode, settings). */
export function CanvasActionsSheet({
  actions,
  guest,
  onOpenLayers,
}: {
  actions: CanvasAction[]
  guest: boolean
  onOpenLayers: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const prototypeMode = useStore((s) => s.prototypeMode)
  const closeThen = (run: () => void) => () => {
    setOpen(false)
    run()
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Tooltip label={t('canvas.canvasActions')} side="bottom" align="end">
        <SheetTrigger asChild>
          <Button variant="bare" size="icon" className="size-10 text-ink" aria-label={t('canvas.canvasActions')}>
            <MoreHorizontalIcon className="size-4" />
          </Button>
        </SheetTrigger>
      </Tooltip>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[calc(var(--app-height)-env(safe-area-inset-top)-12px)] max-w-[500px] gap-0 overflow-hidden rounded-t-panel border-line bg-surface p-0 pb-[env(safe-area-inset-bottom)] shadow-pop [&_[data-slot=sheet-close]]:top-2 [&_[data-slot=sheet-close]]:right-2 [&_[data-slot=sheet-close]]:size-10 [&_[data-slot=sheet-close]]:shadow-none"
      >
        <div className="shrink-0 px-5 pt-4 pr-14 pb-3">
          <SheetTitle className="text-heading font-semibold">{t('canvas.canvasActions')}</SheetTitle>
          <SheetDescription className="sr-only">{t('canvas.canvasActionsDescription')}</SheetDescription>
        </div>
        <div className="canvas-action-list min-h-0 overflow-y-auto overscroll-contain px-3 pb-3">
          <div className="grid grid-flow-col auto-cols-fr gap-2 px-1 pb-3">
            {actions
              .filter(({ id }) => id !== 'present')
              .map(({ id, Icon, label, disabled, run }) => (
                <Button
                  key={id}
                  variant="bare"
                  className="h-auto min-h-16 flex-col gap-1.5 whitespace-normal rounded-card bg-sub px-1 py-2 text-label text-ink hover:bg-paper-deep"
                  disabled={disabled}
                  onClick={closeThen(run)}
                >
                  <Icon className="size-[18px]" /> {label}
                </Button>
              ))}
          </div>
          <div className="flex flex-col border-t border-line-soft pt-1">
            {actions
              .filter(({ id }) => id === 'present')
              .map(({ id, Icon, label, disabled, run }) => (
                <Button key={id} variant="bare" className={sheetRow} disabled={disabled} onClick={closeThen(run)}>
                  <Icon /> {label}
                </Button>
              ))}
            <Button variant="bare" className={sheetRow} onClick={closeThen(onOpenLayers)}>
              <LayersIcon /> {t('canvas.layers')}
            </Button>
            <Button
              variant="bare"
              className={cn(sheetRow, 'aria-pressed:bg-paper-deep')}
              aria-pressed={prototypeMode}
              onClick={closeThen(() => useStore.getState().setPrototypeMode(!prototypeMode))}
            >
              <PrototypeModeIcon /> {prototypeMode ? t('canvas.leavePrototypeMode') : t('canvas.prototypeMode')}
            </Button>
            {!guest && (
              <Button
                variant="bare"
                className={cn(sheetRow, 'mt-1 border-t border-t-line-soft rounded-none text-ink-soft')}
                onClick={() => navigate('/settings')}
              >
                <GearIcon /> {t('shell.settings')}
              </Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
