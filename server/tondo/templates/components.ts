import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import type { ComponentDef } from '../../../shared/components.ts'
import { isRecord } from '../../../shared/frameCommands.ts'
import { TONDO_ATTR } from '../../../shared/tondoAttrs.ts'
import type { Frame } from '../../../shared/types.ts'
import {
  attrOf,
  contextOfDefs,
  kidsOf,
  partsOfShared,
  rootFragment,
  splice,
  useAssignments,
} from '../../componentEngine.ts'

const markers = new RegExp(`${TONDO_ATTR.instance}|${TONDO_ATTR.component}`, 'i')

/** A subset shares only selected mains and the components its contents use.
 * Inspect actual elements, never examples in text, scripts or unrelated attributes. */
export function requiredComponents(components: ComponentDef[], frames: Frame[], frameIds: ReadonlySet<string>) {
  const byId = new Map(components.map((def) => [def.id, def]))
  const ctx = contextOfDefs(() => components)
  const keep = new Set<ComponentDef>()
  const markup = frames.map((frame) => frame.html)

  function include(def: ComponentDef | undefined) {
    if (def && !keep.has(def)) {
      keep.add(def)
      markup.push(def.template)
    }
    return def
  }

  // A hidden child has no rendered marker. Its swap and any assignments
  // inside it survive on the owner, keyed by parts of that owner's template.
  function followOverrides(owner: ComponentDef, parts: unknown) {
    const pending = [{ owner, parts }]
    while (pending.length) {
      const current = pending.pop()!
      if (!isRecord(current.parts)) continue
      const template = partsOfShared(current.owner.template)
      for (const [key, part] of Object.entries(current.parts)) {
        const target = template.get(key)
        if (!target || !isRecord(part)) continue
        if (target.isUse) {
          const swap = typeof part.swap === 'string' ? ctx.find(part.swap) : undefined
          const child = include(swap ?? ctx.find(attrOf(target.el, 'component') ?? ''))
          if (child && isRecord(part.use)) pending.push({ owner: child, parts: part.use.parts })
        } else if (typeof part.html === 'string') markup.push(part.html)
        else if (target.isSlot && typeof part.slot === 'string') markup.push(part.slot)
      }
    }
  }

  function follow(html: string) {
    // Consume a whole reference together. The HTML parser alone would
    // treat a self-closing use as the parent of its following siblings.
    const uses = []
    for (const { start, end, def, parts } of useAssignments(html, ctx)) {
      include(def)
      if (def && parts) followOverrides(def, parts)
      uses.push({ start, end, text: ' ' })
    }
    if (!markers.test(html)) return
    const nodes = kidsOf(rootFragment(uses.length ? splice(html, uses) : html))
    while (nodes.length) {
      const el = nodes.pop()!
      include(byId.get(attrOf(el, TONDO_ATTR.component) ?? ''))
      const owner = include(byId.get(attrOf(el, TONDO_ATTR.instance) ?? ''))
      const raw = attrOf(el, TONDO_ATTR.overrides)
      if (owner && raw) {
        let parts: unknown
        try {
          parts = JSON.parse(raw)
        } catch {
          // The renderer also ignores malformed override JSON.
        }
        if (parts) followOverrides(owner, parts)
      }
      const content = el.tagName === 'template' && 'content' in el ? (el as Tree.Template).content : el
      for (const child of kidsOf(content)) nodes.push(child)
    }
  }

  for (const def of components) if (def.mainFrameId && frameIds.has(def.mainFrameId)) include(def)
  while (markup.length) follow(markup.pop()!)
  return components.filter((def) => keep.has(def))
}
