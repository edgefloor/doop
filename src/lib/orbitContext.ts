import { useLayoutEffect, useMemo } from 'react'
import { scopeFromTargets, scopeTargets } from '../../shared/cardScope'
import { elementIdSelector, isElementId } from '../../shared/elementId'
import type { OrbitContext, OrbitReference } from '../../shared/orbitContext'
import type { CardScope, CardTarget, ClientCanvas, Frame } from '../../shared/types'
import { elementIdAt, readDocument } from './layers'
import { canEditOpenCanvas, pickedSelectors, useStore, type State } from './store'

// A version’s display number belongs to the list the designer saw. Only the
// stable identifiers travel with a task, including through Copy for Codex.
const versionLabels = new WeakMap<OrbitReference, string>()

export function versionReference(frameId: string, versionId: string, label: string): OrbitReference {
  const ref = { kind: 'version' as const, frameId, versionId }
  versionLabels.set(ref, label)
  return ref
}

export function versionLabel(ref: OrbitReference) {
  return versionLabels.get(ref)
}

type Selection = Pick<State, 'canvas' | 'selectedIds' | 'selectedId' | 'selectedElement' | 'selectedElements'>

export function elementTarget(frame: Frame, selector: string): CardTarget {
  const elementId = elementIdAt(frame.html, selector)
  return isElementId(elementId)
    ? { frameId: frame.id, selector, elementId }
    : { frameId: frame.id, selector, frameUpdatedAt: frame.updatedAt }
}

export function orbitSelection(state: Selection): CardScope | undefined {
  const frameId = state.selectedElement?.frameId ?? state.selectedId
  if (!frameId) return
  const frame = state.canvas?.frames.find((f) => f.id === frameId)
  if (!frame) return
  const targets: CardTarget[] = state.selectedIds.filter((id) => id !== frameId).map((id) => ({ frameId: id }))
  if (state.selectedElement) {
    for (const selector of pickedSelectors(state)) targets.push(elementTarget(frame, selector))
  } else targets.push({ frameId })
  return scopeFromTargets(targets)
}

export function isCurrentTarget(canvas: Pick<ClientCanvas, 'frames'>, target: CardTarget): boolean {
  const frame = canvas.frames.find((f) => f.id === target.frameId)
  if (!frame || frame.demo) return false
  if (!target.elementId && !target.selector) return true
  if (!target.elementId && target.frameUpdatedAt !== undefined && frame.updatedAt !== target.frameUpdatedAt)
    return false
  const selector = target.elementId ? elementIdSelector(target.elementId) : target.selector!
  try {
    return readDocument(frame.html).querySelectorAll(selector).length === 1
  } catch {
    return false
  }
}

function selectionKey(s: Omit<Selection, 'canvas'>) {
  return JSON.stringify([s.selectedIds, s.selectedId, s.selectedElement, s.selectedElements])
}

function currentDraft(s: State) {
  const selection = selectionKey(s)
  if (s.orbitDraft?.selection === selection) return s.orbitDraft
  const { references, scope } = s.orbitDraft?.context ?? {}
  // A peer deleting a frame can clear the selection. Keep the missing chip
  // until dismissed instead of turning a scoped edit into a canvas-wide task.
  const canvas = s.canvas
  const next = orbitSelection(s)
  if (scope && canvas) {
    const targets = scopeTargets(scope)
    const lost = targets.some((item) => !isCurrentTarget(canvas, item))
    if (
      lost &&
      (!next ||
        scopeTargets(next).every((item) =>
          targets.some(
            (old) =>
              old.frameId === item.frameId &&
              old.selector === item.selector &&
              old.frameUpdatedAt === item.frameUpdatedAt &&
              old.elementId === item.elementId,
          ),
        ))
    )
      return { selection, context: { scope, references } }
  }
  return { selection, context: { scope: next, references } }
}

const EMPTY: OrbitContext = {}

/** The composer and Connect dialog may unmount independently. Keep the
 *  snapshot with the open canvas, including individual chip dismissals. */
export function useOrbitDraft(canvasId: string) {
  const active = useStore((s) => s.canvas?.id === canvasId)
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedId = useStore((s) => s.selectedId)
  const selectedElement = useStore((s) => s.selectedElement)
  const selectedElements = useStore((s) => s.selectedElements)
  const selection = useMemo(
    () => (active ? selectionKey({ selectedIds, selectedId, selectedElement, selectedElements }) : undefined),
    [active, selectedIds, selectedId, selectedElement, selectedElements],
  )
  const stored = useStore((s) => s.orbitDraft)
  const draft = useMemo(() => {
    if (!selection) return
    return stored?.selection === selection ? stored : currentDraft(useStore.getState())
  }, [selection, stored])
  useLayoutEffect(() => {
    if (draft && draft !== stored && useStore.getState().orbitDraft === stored) useStore.setState({ orbitDraft: draft })
  }, [draft, stored])

  function setContext(context: OrbitContext) {
    const s = useStore.getState()
    if (s.canvas?.id === canvasId && selection && selectionKey(s) === selection)
      useStore.setState({ orbitDraft: { selection, context } })
  }

  return {
    context: draft?.context ?? EMPTY,
    setContext,
    reset: () => setContext({ scope: orbitSelection(useStore.getState()) }),
  }
}

/** Context menus explicitly choose their own target and keep the rest of the draft. */
export function orbitHandoff(canvasId: string, scope?: CardScope) {
  const s = useStore.getState()
  if (s.canvas?.id !== canvasId) return
  const context = currentDraft(s).context
  return { ...context, scope: scope ?? context.scope, task: s.composerDrafts[canvasId] }
}

export function askOrbit(canvasId: string, scope: CardScope, references?: OrbitContext['references']) {
  const s = useStore.getState()
  if (s.canvas?.id !== canvasId || !canEditOpenCanvas(s)) return
  const targets = scopeTargets(scope)
  s.selectMany([...new Set(targets.map((target) => target.frameId))])
  const selectors = targets.flatMap((target) => target.selector ?? [])
  if (selectors.length) s.pickElements(scope.frameId, selectors)
  else s.setSelectedElement(null)
  useStore.setState({
    orbitDraft: {
      selection: selectionKey(useStore.getState()),
      context: { scope, references: references ?? s.orbitDraft?.context.references },
    },
  })
  s.setAgentsOpen(true)
  if (s.uiHidden) s.toggleUiHidden()
  s.setPanelTab('tasks')
  s.requestComposerFocus()
}
