import { scopeFromTargets } from '../../shared/cardScope'
import { OrbitMenuItems } from './OrbitMenuItems'
import { useRef, useState, type MutableRefObject } from 'react'
import type { Frame } from '../../shared/types'
import { api, errorMessage } from '../lib/api'
import { copyFrames, duplicateFrames, hasFrameClip } from '../lib/frameClipboard'
import { pasteFrameClip } from '../lib/elementClipboard'
import { writeCanvasClipboard } from '../lib/canvasClipboard'
import { copyFramePng } from '../lib/frameExport'
import { getExportSettings } from '../lib/exportSettings'
import { deleteFramesTracked } from '../lib/history'
import { cutFrames, isStackLocked, setFramesHidden, setStackLocked } from '../lib/layerEdits'
import { canApproveOpenCanvas, canEditSelection, useStore } from '../lib/store'
import { setFramesStatus, useFrameStatuses } from '../lib/frameApproval'
import { frameStatusOf, isSignOff, type FrameStatus } from '../../shared/frameStatuses'
import { StatusDot } from './FrameApproval'

import { useStore as useDraftStore } from 'zustand'
import { editorSession } from '../lib/editorSession'
import { useFrameSaves } from '../lib/frameSaves'
import { MOD_KEY } from '../lib/keys'
import { t as translate, useT } from '../lib/i18n'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from './ui/context-menu'
import { CheckIcon } from './ui/icons'
import { MenuHint } from './ui/menu'
import { comparisonIds } from '../lib/frameComparison'
import { ActionHint, ActionMenuItem, EditMenuItem, MoveToPageMenu } from './ActionMenuItem'
import { FrameExportModal } from './FrameExportModal'
import { clientIntegrations } from '../integrations'
import { openVersionHistory } from '../lib/actions/registry'
import { trackPngCopy } from '../lib/exportEvents'
import type { LinkTarget } from '../lib/elementLink'
import { copyLayerLink } from '../lib/actions/registry'

async function copyImageUrl(frame: Frame) {
  const notify = useStore.getState().pushNotice
  try {
    await navigator.clipboard.writeText(`${location.origin}/i/${frame.id}.png?scale=2`)
    notify(translate('stage.imageUrlCopied'))
  } catch (err) {
    notify(errorMessage(err, translate('stage.copyImageUrlFailed')))
  }
}

/** "Set as thumbnail" (or back to the default): shown at once, put back if the save fails. */
async function setThumbnail(frame: Frame, picked: boolean) {
  const s = useStore.getState()
  const before = s.canvas?.thumbnailFrameId ?? null
  const next = picked ? frame.id : null
  s.setThumbnailLocal(next)
  try {
    await api.setCanvasThumbnail(frame.canvasId, next)
  } catch (err) {
    /* only on the canvas it was changed on: another one opened meanwhile keeps its own */
    const current = useStore.getState()
    if (current.canvas?.id === frame.canvasId && (current.canvas.thumbnailFrameId ?? null) === next)
      current.setThumbnailLocal(before)
    s.pushNotice(errorMessage(err, translate('stage.thumbnailFailed')))
  }
}

type FrameMenuProps = {
  frame: Frame
  at: MutableRefObject<{ x: number; y: number }>
  /** the element a reader has picked in the frame: readers get this menu
   *  everywhere, so the element's link is offered here */
  element?: LinkTarget
}

/** The items open the dialogs, which outlive the menu, and share the approval
 *  save in flight, which can too: reopened meanwhile, Ready for dev stays off. */
type FrameMenuItemsProps = FrameMenuProps & {
  onExport: (frames: Frame[]) => void
  onHistory: () => void
  savingApproval: boolean
  setSavingApproval: (saving: boolean) => void
}

/** Right-click menu for a frame, opened by FrameView or a Layers row through
 *  `useContextMenu`, which passes the point the right-click happened at —
 *  Paste lands there.
 *
 *  It is mounted only once it has been opened (and stays, for its dialogs,
 *  until another menu opens); the store reads live in the items, which Radix
 *  mounts only while the menu is open. */
export function FrameContextMenu({ frame, at, element }: FrameMenuProps) {
  /* the frames Export… acts on: this one, or the selection it belongs to */
  const [exportFrames, setExportFrames] = useState<Frame[] | null>(null)
  const openingHistory = useRef(false)
  const [savingApproval, setSavingApproval] = useState(false)
  return (
    <>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          // The dialog owns focus once the menu closes.
          if (exportFrames || openingHistory.current) event.preventDefault()
          openingHistory.current = false
        }}
      >
        <FrameMenuItems
          frame={frame}
          at={at}
          element={element}
          onExport={setExportFrames}
          onHistory={() => {
            openingHistory.current = true
            openVersionHistory(frame.id)
          }}
          savingApproval={savingApproval}
          setSavingApproval={setSavingApproval}
        />
      </ContextMenuContent>
      {exportFrames && (
        <FrameExportModal frame={frame} groupFrames={exportFrames} onClose={() => setExportFrames(null)} />
      )}
    </>
  )
}

function FrameMenuItems({
  frame: shown,
  at,
  element,
  onExport,
  onHistory,
  savingApproval,
  setSavingApproval,
}: FrameMenuItemsProps) {
  const t = useT()
  /* the live frame: a Layers row hands over the copy it last drew, which a
     move leaves behind (Copy as PNG renders at the frame's size) */
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === shown.id)) ?? shown
  /* a right-click inside a multi-selection acts on the whole group */
  const selectedIds = useStore((s) => s.selectedIds)
  /* a view or comment link keeps the items that only read the frame */
  const readOnly = useStore((s) => !canEditSelection(s))
  const inspecting = useStore((s) => s.tool === 'inspect')
  const approver = useStore(canApproveOpenCanvas)
  const isThumbnail = useStore((s) => s.canvas?.thumbnailFrameId === frame.id)
  const groupIds = selectedIds.includes(frame.id) ? selectedIds : [frame.id]
  const groupSize = groupIds.length
  const compare = useStore(comparisonIds)
  const pendingSave = useFrameSaves((s) => groupIds.some((id) => !!s.pending[id]))
  const unsaved = useDraftStore(editorSession().htmlDrafts, (drafts) =>
    groupIds.some((id) => drafts[id]?.state === 'dirty'),
  )
  const streaming = useStore((s) => groupIds.some((id) => !!s.streams[id]))
  /* Hide/Show reads as one item: the group shows when every frame in it is hidden */
  const allHidden = useStore((s) => {
    const ids = s.selectedIds.includes(frame.id) ? s.selectedIds : [frame.id]
    return (s.canvas?.frames ?? []).filter((f) => ids.includes(f.id)).every((f) => !!f.hidden)
  })
  function groupFrames(): Frame[] {
    const s = useStore.getState()
    const ids = s.selectedIds.includes(frame.id) ? s.selectedIds : [frame.id]
    return s.canvas?.frames.filter((f) => ids.includes(f.id)) ?? [frame]
  }
  /* Lock reads as one state for the group: it unlocks only once every frame
     in it is locked, otherwise it locks the rest (as ⌘⇧L does) */
  const allLocked = useStore((s) => {
    const ids = s.selectedIds.includes(frame.id) ? s.selectedIds : [frame.id]
    const group = s.canvas?.frames.filter((f) => ids.includes(f.id)) ?? [frame]
    return group.every(isStackLocked)
  })
  function deleteSelection() {
    /* locked frames stay, as they do on ⌫ */
    deleteFramesTracked(groupFrames().filter((f) => !isStackLocked(f)))
  }
  const statuses = useFrameStatuses()
  /* the status every frame in the group shares, if they share one */
  const sharedStatus = useStore((s) => {
    const group = s.canvas?.frames.filter((f) => groupIds.includes(f.id)) ?? [frame]
    const ids = new Set(group.map((f) => frameStatusOf(f.approval, statuses).id))
    return ids.size === 1 ? [...ids][0] : undefined
  })
  async function changeStatus(status: FrameStatus) {
    if (!canApproveOpenCanvas(useStore.getState()) || savingApproval) return
    setSavingApproval(true)
    try {
      await setFramesStatus(groupFrames(), status)
    } finally {
      setSavingApproval(false)
    }
  }
  return (
    <>
      {!readOnly && (
        <EditMenuItem disabled={allLocked} onSelect={() => cutFrames(groupFrames())}>
          {groupSize > 1 ? t('stage.cutFrames', { count: groupSize }) : t('common.cut')}
          <MenuHint>{MOD_KEY}X</MenuHint>
        </EditMenuItem>
      )}
      <ContextMenuItem
        onSelect={() => {
          const frames = groupFrames()
          if (frames.length) writeCanvasClipboard(() => copyFrames(frames))
        }}
      >
        {groupSize > 1 ? t('stage.copyFrames', { count: groupSize }) : t('common.copy')}
        <MenuHint>{MOD_KEY}C</MenuHint>
      </ContextMenuItem>
      {!readOnly && (
        <>
          <EditMenuItem
            disabled={!hasFrameClip()}
            onSelect={() => pasteFrameClip(frame.canvasId, groupSize === 1 ? frame : undefined, at.current)}
          >
            {t('stage.paste')}
            <MenuHint>{MOD_KEY}V</MenuHint>
          </EditMenuItem>
          <EditMenuItem onSelect={() => duplicateFrames(groupFrames())}>
            {groupSize > 1 ? t('stage.duplicateFrames', { count: groupSize }) : t('stage.duplicate')}
            <MenuHint>{MOD_KEY}D</MenuHint>
          </EditMenuItem>
          <EditMenuItem onSelect={() => setFramesHidden(groupFrames(), !allHidden)}>
            {groupSize > 1
              ? t(allHidden ? 'stage.showFrames' : 'stage.hideFrames', { count: groupSize })
              : t(allHidden ? 'stage.show' : 'stage.hide')}
            <MenuHint>{MOD_KEY}⇧H</MenuHint>
          </EditMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() =>
          navigator.clipboard
            .writeText(`${location.origin}/c/${frame.canvasId}?frame=${frame.id}`)
            .then(() => useStore.getState().pushNotice(t('stage.linkCopied')))
            .catch(console.error)
        }
      >
        {t('stage.copyLink')}
        {groupSize === 1 && <ActionHint id="copy-link" />}
      </ContextMenuItem>
      {groupSize > 1 && compare && <ActionMenuItem id="compare-frames" />}
      <OrbitMenuItems
        canvasId={frame.canvasId}
        readOnly={readOnly}
        scope={scopeFromTargets(groupIds.map((frameId) => ({ frameId })))!}
      />
      {element && (element.elementId || !inspecting) && (
        <ContextMenuItem onSelect={() => copyLayerLink(frame, element)}>{t('stage.copyLinkToElement')}</ContextMenuItem>
      )}
      <ContextMenuItem
        onSelect={() => {
          trackPngCopy('frame', 'frame_menu')
          void copyFramePng(frame, getExportSettings().scale)
        }}
      >
        {t('stage.copyAsPng')}
        {groupSize === 1 && <ActionHint id="copy-as-png" />}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void copyImageUrl(frame)}>{t('stage.copyImageUrl')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => onExport(groupFrames())}>{t('stage.exportEllipsis')}</ContextMenuItem>
      <ContextMenuItem onSelect={onHistory}>{t('stage.versionHistory')}</ContextMenuItem>
      {clientIntegrations.map(({ id, FrameMenuItem }) => FrameMenuItem && <FrameMenuItem key={id} frame={frame} />)}
      {!readOnly && groupSize === 1 && (
        <EditMenuItem onSelect={() => void setThumbnail(frame, !isThumbnail)}>
          {isThumbnail ? t('stage.removeThumbnail') : t('stage.setAsThumbnail')}
        </EditMenuItem>
      )}
      {!readOnly && (
        <>
          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={!approver || savingApproval}>
              {groupSize > 1 ? t('stage.setStatusOf', { count: groupSize }) : t('stage.setStatus')}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {statuses.map((status) => (
                <EditMenuItem
                  key={status.id}
                  data-status={status.id}
                  disabled={
                    !approver ||
                    savingApproval ||
                    status.id === sharedStatus ||
                    (isSignOff(status.category) && (pendingSave || streaming || unsaved))
                  }
                  onSelect={() => void changeStatus(status)}
                >
                  <StatusDot status={status} />
                  {status.name}
                  {status.id === sharedStatus && <CheckIcon width={14} height={14} className="ml-auto" aria-hidden />}
                </EditMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <MoveToPageMenu frames={groupFrames()} />
          <EditMenuItem onSelect={() => setStackLocked(groupFrames(), !allLocked)}>
            {groupSize > 1
              ? t(allLocked ? 'stage.unlockFrames' : 'stage.lockFrames', { count: groupSize })
              : t(allLocked ? 'stage.unlock' : 'stage.lock')}
            <MenuHint>{MOD_KEY}⇧L</MenuHint>
          </EditMenuItem>
          <ContextMenuSeparator />
          <EditMenuItem tone="danger" disabled={allLocked} onSelect={deleteSelection}>
            {groupSize > 1 ? t('stage.deleteFrames', { count: groupSize }) : t('stage.deleteFrame')}
            <MenuHint>⌫</MenuHint>
          </EditMenuItem>
        </>
      )}
    </>
  )
}
