import { scopeTargets } from '../../shared/cardScope'
import { parseOrbitContext, type OrbitContext, type OrbitReference } from '../../shared/orbitContext'
import { api } from './api'
import { t } from './i18n'
import { useStore } from './store'

export type CanvasPromptContext = OrbitContext & { task?: string }

const identifier = /^[a-zA-Z0-9_-]{1,128}$/

function referenceRead(ref: OrbitReference): string {
  switch (ref.kind) {
    case 'frame':
      return `get_frame(frame_id="${ref.frameId}")`
    case 'image':
      return `get_frame_screenshot(frame_id="${ref.frameId}")`
    case 'version':
      return `get_frame_version(frame_id="${ref.frameId}", version_id="${ref.versionId}") without restoring it`
    case 'guideline':
      return `get_guidelines(name="${ref.name}")`
    case 'brand':
      return 'get_tokens and list_guidelines, then get_guidelines for the active brand'
    case 'organization':
    case 'project':
      return `get_orbit_instructions(scope="${ref.kind}")`
  }
}

/** A typed task is the only prose allowed through. Refuse pasted markup,
 *  authentication material and signed links without changing the draft. */
function sensitive(text: string) {
  const markup = /<\/?[a-z][^>]*>|<!doctype|data:[\w/+-]+[;,]/i
  const key = /\b(?:dpk_|sk-|ghp_|github_pat_|Bearer\s+)\S+|-----BEGIN [\w ]*PRIVATE KEY/i
  const credential = /\b(?:api[_-]?key|password|secret|authorization|(?:access[_-]?)?token)\s*["']?\s*[:=]/i
  const signed = /https?:\/\/[^\s]*@|[?&](?:td_asset|sig(?:nature)?|key-pair-id|x-(?:amz|goog)-[\w-]+|access_token)=/i
  return markup.test(text) || key.test(text) || credential.test(text) || signed.test(text)
}

/** Never interpolate names, URLs, CSS paths, instruction contents or HTML from
 *  the document. An unstamped element first needs the explicit copy action. */
export function canvasPrompt(canvasId: string, frameIds: readonly string[] = [], context?: CanvasPromptContext) {
  const task = context?.task?.trim()
  if (!identifier.test(canvasId) || frameIds.some((id) => !identifier.test(id)) || (task && sensitive(task))) return ''
  const parsed = parseOrbitContext({
    viewingPageId: context?.viewingPageId,
    scope: context?.scope,
    references: context?.references,
  })
  if (!parsed) return ''
  const targets = parsed.scope ? scopeTargets(parsed.scope) : []
  if (targets.some((item) => item.selector && !item.elementId)) return ''
  const frames = [...new Set([...frameIds, ...targets.map((item) => item.frameId)])]
  const parts = [`Work on Tondo canvas ${canvasId}. Read the canvas with get_canvas.`]
  if (!frames.length && parsed.viewingPageId) {
    parts.push(
      `I was looking at page_id="${parsed.viewingPageId}". This is context only. If the target is unclear, ask before editing.`,
    )
  }
  if (frames.length) {
    const action = parsed.references?.length ? 'inspect the edit targets' : 'inspect only the frames'
    parts.push(`Use get_frame to ${action} with IDs ${frames.join(', ')}. Keep edits within that selection.`)
    if (targets.some((target) => target.elementId)) {
      const selected = targets.map((target) =>
        target.elementId
          ? `frame ${target.frameId} element data-tondo-id="${target.elementId}"`
          : `whole frame ${target.frameId}`,
      )
      parts.push(`Edit only these targets: ${selected.join('; ')}.`)
    }
  }
  if (parsed.references?.length) {
    parts.push(
      `Read these references on that canvas via MCP for guidance only: ${parsed.references.map(referenceRead).join('; ')}.`,
    )
  }
  if (context && (frames.length || parsed.references?.length)) {
    parts.push(
      'Verify each target and reference belongs to this canvas. If one is missing or inaccessible, stop and ask before editing.',
    )
  }
  parts.push(task ? `\nTask: ${task}` : "If I haven't specified a task, ask what I'd like to change before editing.")
  const prompt = parts.join(' ')
  return sensitive(prompt) ? '' : prompt
}

export async function copyCanvasPrompt(
  canvasId: string,
  frameIds: readonly string[],
  notify: (message: string) => void,
  context?: CanvasPromptContext,
) {
  if (context?.task && sensitive(context.task)) return notify(t('connect.privateTask'))
  let resolved = context
  if (context?.viewingPageId || context?.scope || context?.references?.length) {
    const input = parseOrbitContext({
      viewingPageId: context.viewingPageId,
      scope: context.scope,
      references: context.references,
    })
    if (!input || !identifier.test(canvasId)) return notify(t('connect.contextUnavailable'))
    const before = useStore.getState()
    try {
      // Only pointers go to the server. It validates membership, versions and
      // selectors, stamping a new element id only on this explicit action.
      const response = await api.resolveOrbitContext(canvasId, input)
      const canonical = parseOrbitContext(response.context)
      if (!canonical || (input.scope && !canonical.scope) || input.viewingPageId !== canonical.viewingPageId)
        return notify(t('connect.contextUnavailable'))
      const now = useStore.getState()
      if (
        before.canvas?.id === canvasId &&
        (now.canvas?.id !== canvasId || before.canvas.workspaceId !== now.canvas.workspaceId)
      )
        return
      resolved = { ...canonical, task: context.task }
      const draft = now.orbitDraft
      if (
        draft &&
        draft === before.orbitDraft &&
        canonical.scope &&
        context.scope &&
        JSON.stringify(draft.context.scope) === JSON.stringify(context.scope)
      ) {
        useStore.setState({ orbitDraft: { ...draft, context: { ...draft.context, scope: canonical.scope } } })
      }
    } catch {
      return notify(t('connect.contextUnavailable'))
    }
  }
  const text = canvasPrompt(canvasId, frameIds, resolved)
  if (!text) return notify(t('connect.contextUnavailable'))
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Plain HTTP on a LAN and browsers with clipboard access disabled still allow manual copy.
    window.prompt(t('connect.copyPromptManually'), text)
    return
  }
  notify(t('connect.promptCopied'))
}
