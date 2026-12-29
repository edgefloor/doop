import type { ComponentProps, ReactNode } from 'react'
import type { CanvasPageInfo, Frame } from '../../shared/types'
import { canvasPages, framePageId } from '../../shared/pages'
import { chordHint, firstChord } from '../lib/actions/chords'
import { actionById, isEnabled, runAction } from '../lib/actions/registry'
import { useT } from '../lib/i18n'
import { canMoveFromPage, moveFramesToPage } from '../lib/pageEdits'
import { beginMutation } from '../lib/editorMutation'
import { canEditSelection, useStore } from '../lib/store'
import { pageDestinations } from '../lib/pageDestinations'
import { ContextMenuItem, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from './ui/context-menu'
import { PageOption } from './PagePicker'
import { MenuHint } from './ui/menu'

/** The chord a registry command is bound to, as a menu row's trailing hint. */
export function ActionHint({ id }: { id: string }) {
  const chord = firstChord(actionById(id).keys)
  return chord ? <MenuHint>{chordHint(chord)}</MenuHint> : null
}

/** A context-menu row that runs a registry command on the selection: its
 *  name, chord and enabled state come from the registry, so the menu, the
 *  keyboard and the main menu cannot drift apart. The right-click picked the
 *  layer or frame first, so the selection is what was clicked. */
export function ActionMenuItem({
  id,
  label,
  disabled,
  tone,
}: {
  id: string
  label?: ReactNode
  /** greyed for a reason the registry cannot see (a locked layer) */
  disabled?: boolean
  tone?: 'danger'
}) {
  const t = useT()
  const action = actionById(id)
  return (
    <ContextMenuItem tone={tone} disabled={disabled || !isEnabled(action)} onSelect={() => runAction(action)}>
      {label ?? t(action.label)}
      <ActionHint id={id} />
    </ContextMenuItem>
  )
}

/** Direct edits, like registry actions, recheck the tool and role at dispatch.
 *  An open menu may have been drawn before either changed. */
export function EditMenuItem({ onSelect, ...props }: ComponentProps<typeof ContextMenuItem>) {
  return (
    <ContextMenuItem
      {...props}
      onSelect={(event) => {
        if (canEditSelection(useStore.getState())) onSelect?.(event)
      }}
    />
  )
}

/** "Move to page ▸": every other page of the canvas, as Figma lists them.
 *  Locked frames stay where they are; nothing shows on a one-page canvas or
 *  for a reader. */
export function MoveToPageMenu({ frames }: { frames: readonly Frame[] }) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const editable = useStore(canEditSelection)
  const activePageId = useStore((s) => s.activePageId)
  const pendingFrames = useStore((s) => s.pendingFrames)
  const stalePages = useStore((s) => s.stalePages)
  if (!canvas || !editable) return null
  const movable = frames.filter((f) => canMoveFromPage(canvas, f, activePageId, { pendingFrames, stalePages }))
  const here = new Set(frames.map((f) => framePageId(canvas, f)))
  const pages = canvasPages(canvas)
  if (pages.length < 2) return null
  const move = (pageId: string) => {
    const { current: isCurrent } = beginMutation(canvas.id)
    moveFramesToPage(
      canvas,
      movable.map((f) => f.id),
      pageId,
    ).catch(() => {
      if (isCurrent()) useStore.getState().pushNotice(t('panels.pagesMoveFailed'))
    })
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={!movable.length}>{t('stage.moveToPage')}</ContextMenuSubTrigger>
      <ContextMenuSubContent className="max-h-(--radix-context-menu-content-available-height) w-[min(300px,calc(100vw-16px))] overflow-y-auto overscroll-contain">
        <MoveDestinations pages={pages} frames={canvas.frames} here={here} move={move} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

/** A frame menu does not need to examine the other pages until its submenu opens. */
function MoveDestinations({
  pages,
  frames,
  here,
  move,
}: {
  pages: CanvasPageInfo[]
  frames: Frame[]
  here: Set<string>
  move: (pageId: string) => void
}) {
  return pageDestinations(pages, frames, '').map((destination) => {
    const { id } = destination.page
    if (here.size === 1 && here.has(id)) return null
    return (
      <EditMenuItem key={id} textValue={destination.page.name} onSelect={() => move(id)}>
        <PageOption destination={destination} />
      </EditMenuItem>
    )
  })
}
