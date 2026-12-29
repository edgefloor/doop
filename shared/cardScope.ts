import { elementIdOf, elementIdSelector, isElementId } from './elementId.ts'
import type { AgentTask, Canvas, CardScope, CardTarget } from './types.ts'
import { canvasPages, framePageId } from './pages.ts'

/** The default page for new work. A selected frame can move after submission. */
export function cardPageId(
  canvas: Pick<Canvas, 'id' | 'pages' | 'frames'>,
  task: Pick<AgentTask, 'scope' | 'context'>,
) {
  if (task.scope) {
    const frame = canvas.frames.find((f) => f.id === task.scope?.frameId)
    return frame && framePageId(canvas, frame)
  }
  const viewed = task.context?.viewingPageId
  return viewed && canvasPages(canvas).some((page) => page.id === viewed) ? viewed : undefined
}

export const MAX_CARD_CHARS = 4_000
export const MAX_CARD_TARGETS = 128

export function exceedsCardTargetLimit(scope: unknown): boolean {
  return (
    !!scope &&
    typeof scope === 'object' &&
    'additionalTargets' in scope &&
    Array.isArray(scope.additionalTargets) &&
    scope.additionalTargets.length >= MAX_CARD_TARGETS
  )
}

export function scopeFromTargets(targets: CardTarget[]): CardScope | undefined {
  const primary = targets.at(-1)
  if (!primary) return undefined
  return targets.length === 1 ? primary : { ...primary, additionalTargets: targets.slice(0, -1) }
}

export function scopeTargets(scope: CardScope): CardTarget[] {
  const { additionalTargets = [], ...primary } = scope
  return [...additionalTargets, primary]
}

export function parseCardScope(value: unknown, hasFrame?: (id: string) => boolean): CardScope | undefined {
  if (!value || typeof value !== 'object' || exceedsCardTargetLimit(value)) return undefined
  const additional: unknown[] =
    'additionalTargets' in value && Array.isArray(value.additionalTargets) ? value.additionalTargets : []
  const targets = new Map<string, CardTarget>()
  for (const item of [...additional, value]) {
    if (!item || typeof item !== 'object') continue
    const { frameId, selector, elementId, frameUpdatedAt } = item as Record<string, unknown>
    if (typeof frameId !== 'string' || (hasFrame && !hasFrame(frameId))) continue
    const trimmed = typeof selector === 'string' ? selector.trim().slice(0, 1_000) : ''
    const stable = isElementId(elementId) ? elementId : elementIdOf(trimmed)
    const target = stable
      ? { frameId, elementId: stable, selector: elementIdSelector(stable) }
      : trimmed
        ? { frameId, selector: trimmed, ...(typeof frameUpdatedAt === 'number' && { frameUpdatedAt }) }
        : { frameId }
    const key = JSON.stringify(target)
    targets.delete(key)
    targets.set(key, target)
  }
  return scopeFromTargets([...targets.values()])
}
