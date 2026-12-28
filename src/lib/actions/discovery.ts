import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { translateIn, useT, type Translate } from '../i18n'
import { useStore } from '../store'
import { boundOn, chordHint } from './chords'
import { ACTIONS, MENUS, disabledReason, type CanvasAction } from './registry'
import { matchingGroups } from './search'

const menus = [...MENUS, { id: 'general', label: 'actions.menuGeneral' } as const]

function describe(action: CanvasAction, group: string, t: Translate) {
  const reason = disabledReason(action)
  const keys = action.keys?.filter((key) => boundOn(key)) ?? []
  return {
    action,
    group,
    label: t(action.label),
    alternate: translateIn('en', action.label),
    // Keep searches like "auto layout" working alongside the visible "flex layout" label.
    alias: action.id.replaceAll('-', ' '),
    keys,
    hints: keys.map((key) => chordHint(key)),
    reason: reason && t(reason),
  }
}

export type ActionRow = ReturnType<typeof describe>

/** Evaluate the registry when the canvas context changes, not on every keystroke or peer cursor. */
export function useActionCatalog() {
  const t = useT()
  const scope = useStore(
    useShallow((s) => ({
      canvas: s.canvas,
      page: s.activePageId,
      stale: s.stalePages,
      selected: s.selectedIds,
      layer: s.selectedElement,
      layers: s.selectedElements,
      comparison: s.lastComparison,
      find: s.findOrigin,
    })),
  )
  return useMemo(() => {
    const rows = menus.flatMap((menu) =>
      ACTIONS.filter((action) => action.menu === menu.id).map((action) => describe(action, t(menu.label), t)),
    )
    return { scope, rows }
  }, [scope, t])
}

function suggestions({ selected, layer, layers }: ReturnType<typeof useActionCatalog>['scope'], t: Translate) {
  if (layer)
    return {
      heading: t('actions.selectionLayers', { count: layers.length || 1 }),
      ids: ['zoom-selection', 'select-matching', 'group', 'auto-layout', 'copy-properties', 'create-component'],
    }
  if (!selected.length)
    return {
      heading: t('actions.onThisPage'),
      ids: ['find', 'zoom-fit', 'select-all', 'zoom-next-frame', 'present'],
    }
  return {
    heading: t('actions.selectionFrames', { count: selected.length }),
    ids:
      selected.length === 1
        ? ['zoom-selection', 'compare-frames', 'select-children', 'copy-link', 'duplicate', 'version-history']
        : ['zoom-selection', 'compare-frames', 'tidy-up', 'align-left', 'distribute-horizontal-spacing', 'export'],
  }
}

export function paletteGroups({ scope, rows }: ReturnType<typeof useActionCatalog>, query: string, t: Translate) {
  const choices = rows.filter(
    ({ action, reason }) =>
      action.id !== 'palette' && !(reason && (action.hideWhenDisabled || action.menu === 'general')),
  )
  if (query.trim()) return matchingGroups(choices, query)
  const { heading, ids } = suggestions(scope, t)
  const enabled = choices.filter((row) => !row.reason)
  const featured = enabled
    .filter(({ action }) => ids.includes(action.id))
    .sort((a, b) => ids.indexOf(a.action.id) - ids.indexOf(b.action.id))
  return [
    { heading, rows: featured },
    ...menus.map((menu) => ({
      heading: t(menu.label),
      rows: enabled.filter(({ action }) => action.menu === menu.id && !ids.includes(action.id)),
    })),
  ].filter((group) => group.rows.length)
}
