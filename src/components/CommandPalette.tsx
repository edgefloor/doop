import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useDiscoveryFocus } from '../hooks/use-discovery-focus'
import { paletteGroups, useActionCatalog, type ActionRow } from '../lib/actions/discovery'
import { actionById, isEnabled, runAction, type CanvasAction } from '../lib/actions/registry'
import { chordHint, firstChord, matchesChord } from '../lib/actions/chords'
import { useT } from '../lib/i18n'
import { editorSession } from '../lib/editorSession'
import { isHandledKey } from '../lib/keys'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { CheckIcon, LockIcon, SparkIcon } from './ui/icons'
import { Kbd } from './ui/kbd'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'
import { SearchField } from './ui/search-field'

const shortcuts = actionById('shortcuts')
const shortcut = firstChord(shortcuts.keys)

/** Like canvas search, keep focus in the field and the active option by id.
 *  A disabled best match must never promote a different command on Enter. */
export function CommandPalette({ onClose, onAsk }: { onClose: () => void; onAsk: ((prompt: string) => void) | null }) {
  const t = useT()
  const catalog = useActionCatalog()
  const { input, afterCloseRef, focusProps } = useDiscoveryFocus()
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<{ id: string; keyboard: boolean }>()
  const groups = useMemo(() => paletteGroups(catalog, query, t), [catalog, query, t])
  const rows = groups.flatMap((group) => group.rows)
  const index = selection ? rows.findIndex((row) => row.action.id === selection.id) : 0
  const active = rows[index]
  const activeId = active && listId + active.action.id
  const ask = !rows.length && onAsk && query.trim()

  useLayoutEffect(() => {
    if (selection?.keyboard && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [selection, activeId])

  function choose(action: CanvasAction, prompt?: string) {
    if (!isEnabled(action)) return
    const { scope } = catalog
    const draft = editorSession().history.draft
    afterCloseRef.current = () => {
      const now = useStore.getState()
      if (now.canvas?.id !== scope.canvas?.id || now.activePageId !== scope.page) return
      if (action.edit && (now.selectedIds !== scope.selected || now.selectedElements !== scope.layers)) return
      // A blur or tool change while the dialog closes must never redirect
      // an unfinished point's Undo to the document underneath it.
      if ((action.id === 'undo' || action.id === 'redo') && editorSession().history.draft !== draft) return
      if (prompt && onAsk) {
        if (isEnabled(action)) onAsk(prompt)
      } else runAction(action)
    }
    onClose()
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isHandledKey(e.nativeEvent)) return
    if (shortcut && matchesChord(e, shortcut)) {
      e.preventDefault()
      if (!e.repeat) choose(shortcuts)
      return
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Enter' && !e.altKey) {
      e.preventDefault()
      if (!e.repeat && active && !active.reason) choose(active.action)
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step || !rows.length) return
    e.preventDefault()
    // Alt with an arrow jumps to the first option of the adjacent menu.
    const options = e.altKey ? groups.map((group) => group.rows[0]!) : rows
    const from = e.altKey && active ? groups.findIndex((group) => group.rows.includes(active)) : index
    const next = options[(from + step + options.length) % options.length]!
    setSelection({ id: next.action.id, keyboard: true })
  }

  return (
    <Modal
      size="lg"
      onClose={onClose}
      className="flex flex-col overflow-hidden p-0 sm:p-0 [--palette-height:min(528px,var(--app-height)*0.84)] top-[calc(var(--viewport-top,0px)+(var(--app-height)-var(--palette-height))/2)] translate-y-0 max-h-[var(--palette-height)] sm:max-h-[var(--palette-height)] sm:max-w-[min(620px,calc(100vw-24px))]"
      aria-describedby={undefined}
      {...focusProps}
    >
      <ModalTitle className="sr-only">{t('actions.palette')}</ModalTitle>
      <SearchField
        ref={input}
        variant="bar"
        className="shrink-0 pr-12"
        inputClassName="desktop:text-copy"
        role="combobox"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={activeId}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setSelection(undefined)
          if (list.current) list.current.scrollTop = 0
        }}
        onKeyDown={onKeyDown}
        placeholder={t('actions.palettePlaceholder')}
        aria-label={t('actions.palette')}
      />
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label={t('rail.results')}
        className="min-h-0 scroll-py-2 overflow-y-auto overscroll-contain p-2"
      >
        {groups.map(({ heading, rows: items }) => {
          const sharedReason =
            items.length > 1 && items.every((row) => row.reason === items[0]?.reason) && items[0]?.reason
          return (
            <div key={heading} role="group" aria-label={heading}>
              <div
                aria-hidden
                className="flex flex-wrap items-baseline gap-x-2 px-2.5 pt-2 pb-1 text-caption text-ink-soft"
              >
                <span className="font-medium">{heading}</span>
                {sharedReason && <span>· {sharedReason}</span>}
              </div>
              {items.map((row) => (
                <PaletteOption
                  key={row.action.id}
                  id={listId + row.action.id}
                  row={row}
                  sharedReason={!!sharedReason}
                  searching={!!query.trim()}
                  active={row === active}
                  onChoose={() => choose(row.action)}
                  onHover={() => setSelection({ id: row.action.id, keyboard: false })}
                />
              ))}
            </div>
          )
        })}
      </div>
      {!rows.length && (
        <div className="flex min-h-0 flex-col items-center gap-3 overflow-y-auto px-4 pt-2 pb-6">
          <span role="status" className="text-body text-ink-soft">
            {t('actions.paletteEmpty')}
          </span>
          {ask && (
            <Button
              variant="bare"
              size="sm"
              className="max-w-full"
              onClick={() => choose(actionById('ask-agent'), ask)}
            >
              <SparkIcon size="rail" aria-hidden className="text-brand" />
              <span className="truncate">{t('actions.paletteAsk', { query: ask })}</span>
            </Button>
          )}
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-soft px-3 py-2 text-caption text-ink-soft">
        <Button size="sm" variant="bare" onClick={() => choose(shortcuts)}>
          {t('actions.keyboardShortcuts')} {shortcut && <Kbd className="text-ink-soft">{chordHint(shortcut)}</Kbd>}
        </Button>
        {rows.length > 0 && (
          <span aria-hidden className="hidden items-center gap-1 pr-2 sm:flex">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span className="ml-1">{t('rail.navigate')}</span>
            {active && !active.reason && (
              <>
                <Kbd className="ml-3">↩</Kbd>
                {t('actions.runAction')}
              </>
            )}
          </span>
        )}
      </div>
    </Modal>
  )
}

function PaletteOption({
  row,
  id,
  active,
  searching,
  sharedReason,
  onHover,
  onChoose,
}: {
  row: ActionRow
  id: string
  active: boolean
  searching: boolean
  sharedReason: boolean
  onHover: () => void
  onChoose: () => void
}) {
  const { action, label, hints, reason } = row
  const checked = action.checked?.()
  return (
    <Pressable
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      aria-checked={checked}
      aria-disabled={!!reason}
      disabled={!!reason}
      onMouseDown={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        if (!active && e.pointerType === 'mouse' && (e.movementX || e.movementY)) onHover()
      }}
      onClick={onChoose}
      className={cn(
        'flex min-h-9 items-center gap-2.5 rounded-row px-2.5 py-2 text-body text-ink',
        active && 'bg-paper-deep',
        reason && 'cursor-default text-ink-soft',
      )}
    >
      <span className="flex size-3.5 shrink-0 items-center text-ink-soft">
        {reason ? <LockIcon size="rail" aria-hidden /> : checked && <CheckIcon size="rail" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        {label}
        {reason && <span className={sharedReason ? 'sr-only' : 'block text-caption text-ink-soft'}>{reason}</span>}
      </span>
      {hints.length > 0 && (
        <span className="flex max-w-[55%] flex-wrap justify-end gap-1">
          {(searching ? hints : hints.slice(0, 1)).map((hint) => (
            <Kbd key={hint} className="text-ink-soft">
              {hint}
            </Kbd>
          ))}
        </span>
      )}
    </Pressable>
  )
}
