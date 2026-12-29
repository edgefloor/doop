import { useRef, useState, type KeyboardEvent } from 'react'
import { useDiscoveryFocus } from '../hooks/use-discovery-focus'
import { translateIn, useT } from '../lib/i18n'
import { isHandledKey, pressedKey } from '../lib/keys'
import { roleOf, toolAllowed } from '../lib/store'
import { TOOLS } from '../lib/tools'
import { chordHint, IS_MAC, matchesChord, type Chord } from '../lib/actions/chords'
import { useActionCatalog } from '../lib/actions/discovery'
import { matchingGroups } from '../lib/actions/search'
import { Button } from './ui/button'
import { Kbd } from './ui/kbd'
import { Modal, ModalTitle } from './ui/modal'
import { SearchField } from './ui/search-field'

interface Shortcut {
  label: string
  group: string
  alternate: string
  hints: string[]
  keys: Chord[]
  toolKey?: string
  reason: string | null
}

/** A pressed key is an exact lookup. Ordinary typing searches labels, menu
 *  names and any binding on this platform. Neither path dispatches a command. */
export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const t = useT()
  const { rows, scope } = useActionCatalog()
  const role = roleOf(scope)
  const { input, focusProps } = useDiscoveryFocus()
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [listening, setListening] = useState(false)
  const [captured, setCaptured] = useState(false)
  const tools: Shortcut[] = TOOLS.map((tool) => ({
    label: t(tool.label),
    group: t('stage.canvasTools'),
    alternate: translateIn('en', tool.label),
    hints: [tool.id === 'zoom' ? t('actions.holdKey', { key: tool.key }) : tool.key],
    toolKey: tool.key,
    keys: [{ key: tool.key }],
    reason: toolAllowed(tool.id, role) ? null : t(tool.id === 'comment' ? 'actions.needsComment' : 'actions.needsEdit'),
  }))
  const bound = rows.filter((row) => row.keys.length)
  const all: Shortcut[] = [
    ...bound.filter((row) => row.action.menu === 'general'),
    ...tools,
    ...bound.filter((row) => row.action.menu !== 'general'),
  ]
  const filter = listening ? '' : query.trim()
  const groups =
    captured && !listening
      ? matchingGroups(
          all.filter((row) => row.keys.some((key) => chordHint(key) === query)),
          '',
        )
      : matchingGroups(all, filter)

  function search(value: string, exact = false) {
    setQuery(value)
    setCaptured(exact)
    setListening(false)
    if (list.current) list.current.scrollTop = 0
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isHandledKey(e.nativeEvent)) return
    if (!listening) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      const page = e.key === 'PageDown' ? 1 : e.key === 'PageUp' ? -1 : 0
      if (list.current && (step || page)) {
        e.preventDefault()
        list.current.scrollTop += step * 40 + page * list.current.clientHeight
      }
      return
    }
    if (e.key === 'Tab') {
      setListening(false)
      return
    }
    e.preventDefault()
    if (e.repeat || ['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'Escape'].includes(e.key)) return
    const binding = all.flatMap((row) => row.keys).find((key) => matchesChord(e, key))
    const chord = binding ?? {
      key: e.key === ' ' ? 'Space' : pressedKey(e),
      mod: e.metaKey || (!IS_MAC && e.ctrlKey),
      ctrl: IS_MAC && e.ctrlKey,
      shift: e.shiftKey,
      alt: e.altKey,
    }
    search(chordHint(chord), true)
    requestAnimationFrame(() => {
      if (document.activeElement === input.current) input.current?.select()
    })
  }

  return (
    <Modal
      size="lg"
      data-shortcut-capture={listening ? 'waiting' : captured ? 'result' : undefined}
      onClose={onClose}
      aria-describedby={undefined}
      className="flex flex-col overflow-hidden sm:max-w-[min(740px,calc(100vw-24px))] [--sheet-height:min(640px,var(--app-height)*0.84)] top-[calc(var(--viewport-top,0px)+(var(--app-height)-var(--sheet-height))/2)] translate-y-0 max-h-[var(--sheet-height)] sm:max-h-[var(--sheet-height)]"
      {...focusProps}
      onEscapeKeyDown={(e) => {
        focusProps.onEscapeKeyDown(e)
        if (!e.defaultPrevented && listening) {
          e.preventDefault()
          setListening(false)
        }
      }}
    >
      <ModalTitle>{t('actions.keyboardShortcuts')}</ModalTitle>
      <div className="mt-3 flex items-center gap-2">
        <SearchField
          ref={input}
          className="min-w-0 flex-1"
          inputClassName="placeholder:text-body"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={listening ? '' : query}
          readOnly={listening}
          onChange={(e) => search(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t(listening ? 'actions.waitingForKeys' : 'actions.shortcutsSearch')}
          aria-label={t(listening ? 'actions.waitingForKeys' : 'actions.shortcutsSearch')}
        />
        <Button
          size="sm"
          variant={listening ? 'primary' : 'default'}
          aria-pressed={listening}
          onClick={() => {
            setListening(!listening)
            input.current?.focus()
          }}
        >
          {t(listening ? 'common.cancel' : 'actions.tryShortcut')}
        </Button>
      </div>
      <div
        ref={list}
        className="mt-3 min-h-0 overflow-y-auto overscroll-contain pr-1"
        aria-live={captured && !listening ? 'polite' : 'off'}
      >
        {!groups.length && (
          <p role="status" className="py-6 text-center text-body wrap-anywhere text-ink-soft">
            {t('actions.shortcutsEmpty', { query: query.trim() })}
          </p>
        )}
        <div className={!filter ? 'columns-1 gap-7 sm:columns-2' : ''}>
          {groups.map(({ heading: group, rows: hits }) => (
            <section key={group} className="mb-4 break-inside-avoid">
              <h3 className="mb-1 text-caption font-medium text-ink-soft">{group}</h3>
              <ul>
                {hits.map((row) => (
                  <li
                    key={row.label}
                    className="flex items-center justify-between gap-2 py-1 text-body text-ink break-inside-avoid"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {row.label}
                      {(filter || row.toolKey) && row.reason && (
                        <span className="block text-caption text-ink-soft">{row.reason}</span>
                      )}
                    </span>
                    <span className="flex max-w-[60%] flex-wrap justify-end gap-1">
                      {row.hints.map((hint) => (
                        <Kbd key={hint} className="px-1.5 text-ink-soft">
                          {hint}
                        </Kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Modal>
  )
}
