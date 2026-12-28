import { nanoid } from 'nanoid'
import { isCanvasElementHtml, previewFrameOf } from '../../../shared/canvasPreview.ts'
import { referenceNames } from '../../../shared/componentCommands.ts'
import type { ComponentDef } from '../../../shared/components.ts'
import { stackOf } from '../../../shared/frameStack.ts'
import { canvasPages, framePageId } from '../../../shared/pages.ts'
import { TONDO_ATTR } from '../../../shared/tondoAttrs.ts'
import type { TemplatePublish, TemplateSource } from '../../../shared/tondoTemplates.ts'
import type { Canvas, Frame } from '../../../shared/types.ts'
import { withoutImportIdentity } from '../../communityOrigins.ts'
import { parsePublicHttpUrl } from '../../publicUrl.ts'
import { writtenFrames } from '../../writeOut.ts'
import { TemplateError } from './access.ts'

export function sourceChoices(source: Canvas): TemplateSource {
  return {
    pages: canvasPages(source).map(({ id, name }) => ({ id, name })),
    frames: source.frames
      .filter((frame) => !frame.demo)
      .map((frame) => ({
        id: frame.id,
        name: frame.name,
        pageId: framePageId(source, frame),
        width: frame.width,
        height: frame.height,
        hidden: frame.hidden,
        locked: frame.locked,
      })),
  }
}

/** Only visit a detached design. References can occur in an instance override,
 * a component stylesheet, a token value or a guideline as well as a frame. */
export function rewriteStrings(value: unknown, rewrite: (text: string) => string) {
  if (!value || typeof value !== 'object') return
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === 'string') Reflect.set(value, key, rewrite(field))
    else rewriteStrings(field, rewrite)
  }
}

/** Block Tondo capabilities and private endpoints even inside a guideline or
 * an imported style rule. Public design resources can still load as usual. */
export function checkContent(text: string) {
  for (const [url] of text.matchAll(/https?:\/\/[^\s"'()<>]+/gi)) {
    try {
      parsePublicHttpUrl(url)
    } catch {
      throw new TemplateError(400, 'Remove private links before publishing.')
    }
  }
  if (
    /\/(?:api|c|i|u)\/[\w-]+/i.test(text) ||
    /(?:td_asset|x-amz-signature|x-goog-signature|access[_-]?token|api[_-]?key|password|signature|token|secret)["']?\s*(?:=|:\s*["'])/i.test(
      text,
    ) ||
    /\bbearer\s+[\w.-]+/i.test(text)
  )
    throw new TemplateError(400, 'Remove private links and credentials before publishing.')
  return text
}

export function catalogText(text: string) {
  if (/\/a\/[\w-]+/i.test(text)) throw new TemplateError(400, 'Remove asset links from catalog text.')
  return checkContent(text)
}

const componentMarker = new RegExp(
  String.raw`\s(?:${TONDO_ATTR.instance}|${TONDO_ATTR.component}|component)\s*=\s*["']([^"']+)["']`,
  'gi',
)

/** Follow selected mains and nested instances, including swaps in component overrides. */
function requiredComponents(components: ComponentDef[], frames: Frame[], frameIds: ReadonlySet<string>) {
  const byId = new Map(components.map((def) => [def.id, def]))
  const byName = new Map(components.map((def) => [def.name.toLowerCase(), def]))
  const keep = new Set(components.filter((def) => def.mainFrameId && frameIds.has(def.mainFrameId)))
  function include(ref: string) {
    const def = byId.get(ref) ?? byName.get(ref.trim().toLowerCase())
    if (def) keep.add(def)
  }
  function follow(html: string) {
    for (const match of html.matchAll(componentMarker)) include(match[1]!)
    for (const ref of referenceNames(html).keys()) include(ref)
  }
  for (const frame of frames) follow(frame.html)
  // Set iteration visits newly added dependencies once, even for cycles.
  for (const def of keep) follow(def.template)
  return components.filter((def) => keep.has(def))
}

export async function selectDesign(source: Canvas, selection?: TemplatePublish['selection']) {
  const pageIds = selection && new Set(selection.pageIds)
  const frameIds = selection && new Set(selection.frameIds)
  const select = () => source.frames.filter((frame) => !frame.demo && (!frameIds || frameIds.has(frame.id)))
  const written = await writtenFrames(source.id, select)
  const pages = canvasPages(source).filter((page) => !pageIds || pageIds.has(page.id))
  const frames = select().map((frame) => written.whole(frame))
  if (
    !frames.length ||
    (pageIds && (pageIds.size !== pages.length || frames.some((frame) => !pageIds.has(framePageId(source, frame))))) ||
    (frameIds && frameIds.size !== frames.length)
  )
    throw new TemplateError(400, 'Select frames from pages on this canvas.')

  const guides = source.guides?.filter((guide) => !pageIds || pageIds.has(guide.pageId))
  let components = source.components?.filter((def) => def.status !== 'deleted')
  if (frameIds && components && (frames.length !== source.frames.length || pages.length !== canvasPages(source).length))
    components = requiredComponents(components, frames, frameIds)
  return { pages, frames, guides, components }
}

export async function snapshot(source: Canvas, selection?: TemplatePublish['selection']): Promise<Canvas> {
  const { pages, frames, guides, components } = await selectDesign(source, selection)
  // An allowlist deliberately leaves out membership, imports, approvals, code
  // connections and historical versions that might contain unpublished work.
  const design: Canvas = {
    id: source.id,
    name: '',
    createdAt: 0,
    updatedAt: 0,
    pages: pages.map(({ id, name, background, startFrameId }) => ({
      id,
      name: catalogText(name),
      background,
      startFrameId,
    })),
    frames: frames.map((frame) => ({
      id: frame.id,
      pageId: framePageId(source, frame),
      canvasId: source.id,
      name: catalogText(frame.name),
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      z: stackOf(frame),
      rotation: frame.rotation,
      hidden: frame.hidden,
      locked: frame.locked,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: '',
      html: withoutImportIdentity(frame.html),
    })),
    thumbnailFrameId: source.thumbnailFrameId,
    guides,
    printColors: source.printColors,
    tokens: source.tokens,
    tokenThemes: source.tokenThemes,
    guidelines: source.guidelines,
    components: components?.map((def) => ({
      id: def.id,
      name: def.name,
      description: def.description,
      template: withoutImportIdentity(def.template),
      css: def.css,
      rawCss: def.rawCss,
      head: def.head.map(withoutImportIdentity),
      props: def.props,
      slots: def.slots,
      rev: def.rev,
      renderRev: def.renderRev,
      mainFrameId: def.mainFrameId,
      history: [],
      createdAt: 0,
      updatedAt: 0,
      updatedBy: '',
    })),
  }
  const detached = structuredClone(design)
  rekey(detached, nanoid(10), '', 0, new Set(source.frames.map((frame) => frame.id)))
  return detached
}

/** Both the stored publication and every student copy get their own identities.
 * Remap prototype actions in nested component props and overrides too. */
export function rekey(design: Canvas, canvasId: string, by: string, now: number, sourceFrames?: ReadonlySet<string>) {
  const frames = new Map(design.frames.map((frame) => [frame.id, nanoid(10)]))
  const pages = new Map(canvasPages(design).map((page) => [page.id, nanoid(10)]))
  const components = new Map(design.components?.map((def) => [def.id, nanoid(10)]))
  const original = design.id
  design.id = canvasId
  design.createdAt = design.updatedAt = now
  design.thumbnailFrameId = frames.get(design.thumbnailFrameId ?? '')
  for (const page of canvasPages(design)) {
    page.id = pages.get(page.id)!
    page.startFrameId = frames.get(page.startFrameId ?? '')
  }
  for (const guide of design.guides ?? []) {
    guide.id = nanoid(10)
    guide.pageId = pages.get(guide.pageId)!
  }
  for (const frame of design.frames) {
    frame.id = frames.get(frame.id)!
    frame.canvasId = canvasId
    frame.pageId = pages.get(frame.pageId!)
    frame.createdAt = now
  }
  for (const def of design.components ?? []) {
    def.mainFrameId = frames.get(def.mainFrameId ?? '') ?? null
    def.createdAt = now
  }
  rewriteStrings(design, (text) => {
    const linked = text.replace(/\b(navigate|overlay|swap-overlay):([\w-]+)/g, (action, kind: string, id: string) => {
      const target = frames.get(id)
      if (target) return kind + ':' + target
      return sourceFrames?.has(id) ? '' : action
    })
    if (!components.size) return linked.replaceAll(original, canvasId)
    return linked.replace(/[\w-]+/g, (word) => components.get(word) ?? (word === original ? canvasId : word))
  })
  for (const item of [
    ...design.frames,
    ...(design.components ?? []),
    ...(design.tokens ?? []),
    ...(design.guidelines ?? []),
  ]) {
    item.updatedAt = now
    item.updatedBy = by
  }
  design.previewFrameId = previewFrameOf(design, (frame) => isCanvasElementHtml(frame.html)) ?? ''
}
