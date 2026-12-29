import { Fragment, useMemo, useRef, useState } from 'react'
import { activeComponents, componentSignature, type WireComponentDef } from '../../shared/components'
import { api, noticeFailure } from '../lib/api'
import { matchesComponent, matchingChoices } from '../lib/componentSearch'
import { trackComponentInteraction } from '../lib/componentEvents'
import { COMPONENT_DRAG_TYPE, goToMain, placeComponent, removeComponent, renameComponent } from '../lib/components'
import { useT } from '../lib/i18n'
import type { useCanvasLibrary } from '../lib/library'
import { useLibraryResume } from '../lib/libraryResume'
import { cn } from '@/lib/utils'
import { canEditSelection, useStore } from '../lib/store'
import { ImportBrowser } from './ComponentImport'
import { ComponentPreviewDialog } from './ComponentPreviewDialog'
import { Pressable } from './ui/pressable'
import { ComponentThumb, usePreviewStamp } from './ComponentThumb'
import { LibraryNotices, LibrarySection, LibraryUpgradeFlow, PublishLibraryDialog } from './LibrarySection'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from './ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { BookOpenIcon, ComponentIcon, MoreHorizontalIcon, SlidersIcon, WebIcon, ZoomInIcon } from './ui/icons'
import { IconButton } from './ui/icon-button'
import { Input } from './ui/input'
import { PanelSearch } from './ui/panel'

/** The card's name as a field: Enter or a blur saves, Escape puts it back. */
function ComponentNameInput({ def, onDone }: { def: WireComponentDef; onDone: () => void }) {
  const t = useT()
  const finished = useRef(false)
  function finish(input: HTMLInputElement, save: boolean) {
    if (finished.current) return
    finished.current = true
    if (save) void renameComponent(def, input.value)
    onDone()
  }
  return (
    <Input
      autoFocus
      aria-label={t('components.nameAria')}
      variant="bare"
      inputSize="auto"
      className="h-5 min-w-0 flex-1 bg-surface px-1 text-ink shadow-elevation-1-focus desktop:text-body"
      defaultValue={def.name}
      onFocus={(event) => event.target.select()}
      onBlur={(event) => finish(event.currentTarget, true)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
        event.preventDefault()
        finish(event.currentTarget, event.key === 'Enter')
      }}
    />
  )
}

/** One entry of a component card's menu. The card's "…" button and a right-click
 *  on the card open the same entries. */
interface CardAction {
  id: 'insert' | 'rename' | 'main' | 'publish' | 'pull' | 'delete'
  label: string
  danger?: boolean
  /** a rule above it, setting it apart from the entries before */
  apart?: boolean
}

/** The library rail: what this canvas has, what it could turn into components,
 *  and what other canvases offer. */
export function ComponentsPanel({
  shared,
  onReveal,
}: {
  shared: ReturnType<typeof useCanvasLibrary>
  onReveal?: () => void
}) {
  const t = useT()
  const canvasId = useStore((s) => s.canvas?.id)
  const components = useStore((s) => s.canvas?.components)
  const canvasName = useStore((s) => s.canvas?.name)
  const canEdit = useStore(canEditSelection)
  const previewStamp = usePreviewStamp()
  /* the publish dialog (`only` = opened from that component's menu) and the way to a library */
  const [publishing, setPublishing] = useState<{ only?: string } | null>(null)
  const [wall, setWall] = useState<{ workspaceId?: string; reason: string; only?: string } | null>(null)
  /* back from checkout: the publish dialog they were on the way to */
  useLibraryResume({
    canvasId,
    canEdit,
    status: shared.status,
    reload: shared.reload,
    onPublish: (only) => setPublishing(only ? { only } : {}),
  })
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<WireComponentDef | null>(null)
  /* importing: the panel lists the other canvases, and one picked opens its components */
  const [browsing, setBrowsing] = useState<'canvases' | 'community' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<WireComponentDef | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  /* Rename was picked from a card's menu, and its field waits for the menu to close */
  const renameFromMenu = useRef(false)

  const shown = useMemo(() => {
    const wanted = query.trim()
    return activeComponents(components)
      .filter((def) => !wanted || matchesComponent(wanted, componentSignature(def), def.description))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [components, query])

  if (!canvasId) return null
  const status = shared.status
  const updates = new Set(status?.updates.map((update) => update.id))
  /* publish this component: the dialog where the canvas may have a library, else the way to one */
  const share = (def?: WireComponentDef) => {
    if (!status) return
    if (status.entitled) return setPublishing(def ? { only: def.id } : {})
    setWall({
      ...(status.blocked === 'plan_required' ? { workspaceId: status.workspaceId } : {}),
      reason: def ? t('components.libraryWallReasonOne', { name: def.name }) : t('components.libraryWallReason'),
      ...(def ? { only: def.id } : {}),
    })
  }
  /* what the signed-in person may do with a component, in menu order */
  const actionsFor = (def: WireComponentDef): CardAction[] => {
    const linked = !!def.source?.library
    const publishable = !def.source && def.rev > 0 && !!status?.canPublish && (status.entitled || !!status.billing)
    const pullable = !!def.source && (!linked || updates.has(def.id))
    const entries: (CardAction | false)[] = [
      canEdit && { id: 'insert', label: t('components.insertInstance') },
      canEdit && !linked && { id: 'rename', label: t('components.rename') },
      { id: 'main', label: linked ? t('components.libraryOpen') : t('components.goToMain') },
      canEdit && publishable && { id: 'publish', label: t('components.libraryPublishOne') },
      canEdit && pullable && { id: 'pull', label: t('components.pullUpdate') },
      canEdit && { id: 'delete', label: t('components.deleteComponent'), danger: true, apart: true },
    ]
    return entries.filter((entry) => entry !== false)
  }
  const run = (def: WireComponentDef, action: CardAction['id']) => {
    if (action !== 'main' && !canEditSelection(useStore.getState())) return
    switch (action) {
      case 'insert':
        trackComponentInteraction('insert_instance')
        return void placeComponent(def)
      case 'rename':
        /* the field opens once the menu has closed (`closeAutoFocus` below) */
        renameFromMenu.current = true
        return
      case 'main':
        return goToMain(def)
      case 'publish':
        return share(def)
      case 'pull':
        trackComponentInteraction('pull_update')
        api
          .syncComponent(canvasId, def.id)
          .then(({ updated }) =>
            useStore
              .getState()
              .pushNotice(updated ? t('components.pulled', { name: def.name }) : t('components.upToDate')),
          )
          .catch(noticeFailure(t('components.pullFailed')))
        return
      case 'delete':
        return setConfirmDelete(def)
    }
  }
  /* Rename picked from a menu opens the field in place of the focus the menu
     would hand back, which would blur the new field at once */
  const closeAutoFocus = (def: WireComponentDef) => (event: Event) => {
    if (!renameFromMenu.current) return
    renameFromMenu.current = false
    event.preventDefault()
    setRenaming(def.id)
  }
  if (canEdit && browsing)
    return (
      <ImportBrowser
        key={canvasId}
        canvasId={canvasId}
        community={browsing === 'community'}
        onBack={() => setBrowsing(null)}
      />
    )

  return (
    <>
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pt-2 pb-3"
        ref={list}
        data-slot="components-panel"
      >
        <LibraryNotices
          key={canvasId}
          onRefresh={shared.reload}
          canvasId={canvasId}
          canEdit={canEdit}
          status={status}
          onPublish={() => share()}
        />
        {canEdit && (
          <div className="flex flex-col gap-1.5 border-b border-line-soft pb-2.5">
            <Button size="sm" onClick={() => setBrowsing('canvases')}>
              {t('components.importFromCanvas')}
            </Button>
            <Button size="sm" onClick={() => setBrowsing('community')}>
              <WebIcon size="rail" aria-hidden />
              {t('components.browseCommunity')}
            </Button>
          </div>
        )}
        {shown.map((def) => {
          const actions = actionsFor(def)
          const choices = def.props.filter((prop) => prop.type === 'boolean' || prop.type === 'enum')
          const matches = matchingChoices(def, query)
          const matched = Object.values(matches)
          const state = choices.flatMap((prop) => prop.options ?? prop.name)
          return (
            <ContextMenu key={def.id}>
              <ContextMenuTrigger asChild disabled={renaming === def.id}>
                <article className="flex flex-col gap-1.5" data-component-card={def.name}>
                  {/* the card is picked up and dropped onto the canvas; the menu holds the rest */}
                  <div
                    draggable={canEdit && renaming !== def.id}
                    aria-label={canEdit ? t('components.dragHint', { name: def.name }) : def.name}
                    className={cn(
                      'flex w-full flex-col gap-1.5 text-left',
                      canEdit && 'cursor-grab active:cursor-grabbing',
                    )}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(COMPONENT_DRAG_TYPE, def.id)
                      event.dataTransfer.effectAllowed = 'copy'
                    }}
                  >
                    <Pressable
                      focus="ring"
                      className="group/preview relative rounded-row"
                      aria-label={t('components.openPreview', { name: def.name })}
                      aria-haspopup="dialog"
                      onClick={() => setPreview(def)}
                    >
                      <ComponentThumb
                        title={t('components.previewTitle', { name: def.name })}
                        sheetKey={`${canvasId}:${def.id}:${def.rev}:${previewStamp}`}
                        load={() => api.componentPreview(canvasId, def.id)}
                      />
                      <span className="pointer-events-none absolute top-1.5 right-1.5 rounded-row bg-surface p-1.5 text-ink-soft opacity-0 shadow-ring transition-opacity group-hover/preview:opacity-100 group-focus-visible/preview:opacity-100 phone:opacity-100">
                        <ZoomInIcon size="rail" aria-hidden />
                      </span>
                    </Pressable>
                    <span className="flex min-w-0 items-center gap-1.5 text-body text-ink">
                      {def.source?.library ? (
                        <BookOpenIcon
                          size="rail"
                          className="flex-none text-brand"
                          aria-label={t('components.libraryLinked')}
                        />
                      ) : (
                        <ComponentIcon size="rail" className="flex-none text-brand" />
                      )}
                      {canEdit && renaming === def.id ? (
                        <ComponentNameInput def={def} onDone={() => setRenaming(null)} />
                      ) : (
                        <span
                          className="line-clamp-2 wrap-anywhere"
                          title={def.name}
                          onDoubleClick={canEdit && !def.source?.library ? () => setRenaming(def.id) : undefined}
                        >
                          {def.name}
                        </span>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            size="sm"
                            className="ml-auto flex-none"
                            aria-label={t('components.moreActions', { name: def.name })}
                            data-component-menu
                          >
                            <MoreHorizontalIcon size="rail" aria-hidden />
                          </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" width="md" onCloseAutoFocus={closeAutoFocus(def)}>
                          {actions.map((action) => (
                            <Fragment key={action.id}>
                              {action.apart && <DropdownMenuSeparator />}
                              <DropdownMenuItem
                                tone={action.danger ? 'danger' : 'default'}
                                onSelect={() => run(def, action.id)}
                              >
                                {action.label}
                              </DropdownMenuItem>
                            </Fragment>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </span>
                  </div>
                  {state.length > 0 && (
                    <Pressable
                      className={cn(
                        'flex min-w-0 items-center gap-1.5 rounded-tag text-caption text-ink-soft hover:text-ink',
                        matched.length > 0 && 'font-medium text-brand',
                      )}
                      aria-haspopup="dialog"
                      onClick={() => setPreview(def)}
                    >
                      <SlidersIcon size="rail" className="shrink-0" aria-hidden />
                      <span className="truncate">
                        {matched.length
                          ? t('components.openPreview', { name: matched.join(' · ') })
                          : state.join(' · ')}
                      </span>
                    </Pressable>
                  )}
                  {def.description && <p className="line-clamp-2 text-caption text-ink-soft">{def.description}</p>}
                </article>
              </ContextMenuTrigger>
              <ContextMenuContent onCloseAutoFocus={closeAutoFocus(def)} data-component-context-menu={def.name}>
                {actions.map((action) => (
                  <Fragment key={action.id}>
                    {action.apart && <ContextMenuSeparator />}
                    <ContextMenuItem tone={action.danger ? 'danger' : 'default'} onSelect={() => run(def, action.id)}>
                      {action.label}
                    </ContextMenuItem>
                  </Fragment>
                ))}
              </ContextMenuContent>
            </ContextMenu>
          )
        })}
        {preview && (
          <ComponentPreviewDialog
            canvasId={canvasId}
            initial={preview}
            query={query}
            stamp={previewStamp}
            onClose={(placed) => {
              setPreview(null)
              if (placed) onReveal?.()
            }}
          />
        )}
        <LibrarySection
          empty={
            shown.length === 0 ? (
              <p className="px-0.5 text-caption text-ink-soft">
                {query.trim() ? t('components.noMatch') : t('components.empty')}
              </p>
            ) : null
          }
          canvasId={canvasId}
          canEdit={canEdit}
          query={query}
          status={status}
          libraries={shared.libraries}
          onPublish={() => share()}
          onWall={(next) => setWall({ ...next, reason: t('components.libraryWallReason') })}
        />
        {publishing && status && (
          <PublishLibraryDialog
            canvasId={canvasId}
            status={status}
            only={publishing.only}
            onClose={() => setPublishing(null)}
            onDone={() => {
              setPublishing(null)
              shared.reload()
            }}
          />
        )}
        {wall && (
          <LibraryUpgradeFlow
            canvas={{ id: canvasId, name: canvasName ?? '' }}
            wall={wall}
            reason={wall.reason}
            only={wall.only}
            onClose={() => setWall(null)}
            onDone={() => {
              setWall(null)
              shared.reload()
            }}
          />
        )}
        <ConfirmDialog
          open={!!confirmDelete}
          onOpenChange={(open) => !open && setConfirmDelete(null)}
          title={t('components.deleteConfirmTitle', { name: confirmDelete?.name ?? '' })}
          description={t('components.deleteConfirmDescription')}
          confirmLabel={t('components.deleteComponent')}
          destructive
          onConfirm={() => {
            const target = confirmDelete
            setConfirmDelete(null)
            if (target && canEditSelection(useStore.getState())) void removeComponent(target)
          }}
        />
      </div>
      <PanelSearch
        value={query}
        placeholder={t('components.search')}
        onChange={(value) => {
          setQuery(value)
          if (list.current) list.current.scrollTop = 0
        }}
      />
    </>
  )
}
