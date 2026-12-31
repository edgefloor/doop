import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import type { ScopedCodeMode } from '../../packages/orbit/index.ts'
import type { OrbitTask } from './session.ts'
import type { WorkspaceTools } from './workspace.ts'
import type { RunState } from './runState.ts'
import { FREQUENT, toolDiscovery } from './toolDiscovery.ts'
import { CANVAS_READS, PARALLEL_READS } from './toolReads.ts'

// New mutations default to direct-only. In particular, scripts cannot finish,
// approve, spend quota, send feedback or cross the website import barrier.
const SCRIPT_WRITES = new Set([
  'copy_image_to_canvas',
  'create_frame',
  'append_frame_html',
  'edit_frame_html',
  'set_frame_html',
  'update_frame',
  'create_canvas_page',
  'set_page_background',
  'export_frame',
  'set_prototype_start',
  'create_tokens',
  'set_tokens',
  'set_token_themes',
  'create_component',
  'create_components',
  'update_component',
  'update_instances',
])

type Reply = Anthropic.ToolResultBlockParam
type Blocks = Exclude<NonNullable<Reply['content']>, string>
type Dispatch = WorkspaceTools['execute']
type Entry = { tool: Anthropic.Tool; run: Dispatch; scripted: boolean }
export const IMAGE_BUDGET = 8 * 1024 * 1024
const IMAGE_LIMIT = 12

function parse(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// The renderer records verification before returning. If its pixels cannot
// reach the model, undo only checks earned by this capture, never any edits.
function captureChecks(state: RunState, frameId: unknown) {
  const frame = typeof frameId === 'string' && !state.verifiedFrames.has(frameId) ? frameId : undefined
  const unchecked = [...state.componentChecks.values()].filter((check) => !check.verified)
  return () => {
    if (frame) state.verifiedFrames.delete(frame)
    for (const check of unchecked) check.verified = false
  }
}

function scriptInvocation(state: RunState, dispatch: Dispatch): ReturnType<ScopedCodeMode<Blocks>['begin']> {
  const media: Blocks = []
  const undo: (() => void)[] = []
  let bytes = 0
  let count = 0
  function reserve(images: number, size: number) {
    if (count + images > IMAGE_LIMIT || bytes + size > IMAGE_BUDGET) return false
    bytes += size
    count += images
    return true
  }
  return {
    media(kind, url) {
      if (kind !== 'image' || !state.vision || url.length > IMAGE_BUDGET + 32) return false
      const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
      if (!match) return false
      const data = match[2]!
      if (data.length % 4 || !reserve(1, data.length)) return false
      const media_type = match[1] as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
      media.push({ type: 'image', source: { type: 'base64', media_type, data } })
      return true
    },
    async execute(name, input, signal, notify = () => {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Expected tool arguments as an object.')
      const capture = name === 'screenshot_frame' || name === 'screenshot_component'
      const rollback = capture ? captureChecks(state, 'frame_id' in input ? input.frame_id : undefined) : undefined
      const notes: [string, string?][] = []
      try {
        const result = await dispatch(
          { type: 'tool_use', id: randomUUID(), name, input },
          signal,
          (note, key?: string) => notes.push([note, key]),
        )
        signal.throwIfAborted()
        const blocks = result.content
        const text =
          typeof blocks === 'string'
            ? blocks
            : (blocks ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
        if (result.is_error) throw new Error(text || 'Tool failed.')
        // Keep the original bytes and captions outside the script and store().
        const images = Array.isArray(blocks) ? blocks.filter((b) => b.type === 'image') : []
        if (capture && state.vision && !images.length) throw new Error('No image returned. Capture the render again.')
        if (Array.isArray(blocks) && images.length && state.vision) {
          const size = images.reduce((n, b) => n + (b.source.type === 'base64' ? b.source.data.length : Infinity), 0)
          const first = count + 1
          if (!reserve(images.length, size))
            throw new Error(
              'Image limit reached. Capture fewer images in a fresh call or use the direct screenshot tool.',
            )
          media.push({ type: 'text', text: name + ' · image ' + first })
          // Long browser evaluations and listings are for the program to filter.
          for (const block of blocks) {
            if (block.type === 'image') media.push(block)
            else if (block.type === 'text' && block.text.length <= 1000) media.push(block)
          }
        }
        if (rollback) undo.push(rollback)
        for (const [note, key] of notes) notify(note, key)
        return parse(text)
      } catch (error) {
        rollback?.()
        throw error
      }
    },
    drain(output) {
      if (!media.length) return output
      undo.length = 0
      return { content: [{ type: 'text', text: output.content }, ...media.splice(0)] }
    },
    finish(output) {
      if (output.is_error && undo.length) {
        for (const rollback of undo) rollback()
        return {
          ...output,
          content: output.content + '\nScript captures were discarded. Check the current renders again.',
        }
      }
      if (output.is_error || !media.length) return output
      return { content: [{ type: 'text', text: output.content }, ...media] }
    },
  }
}

/** Build only from this run's filtered canvas grant and existing host grant.
 * The same entries drive declarations, discovery and both execution paths. */
export function toolRegistry(
  task: Pick<OrbitTask, 'execute' | 'runState' | 'canvasId'> & { runTools: readonly Anthropic.Tool[] },
  workspace: WorkspaceTools | undefined,
  codeEnabled: boolean,
  scriptOnly = false,
  nested?: (call: { id: string; name: string }) => Promise<undefined | ((error: boolean) => Promise<void>)>,
) {
  const entries = new Map<string, Entry>()
  const register = (tool: Anthropic.Tool, run: Dispatch, scripted: boolean) => {
    if (entries.has(tool.name)) throw new Error('Duplicate tool: ' + tool.name)
    entries.set(tool.name, { tool, run, scripted })
  }
  const canvas: Dispatch = (block, signal, notify) => task.execute(block, notify, signal)
  for (const tool of task.runTools) register(tool, canvas, CANVAS_READS.has(tool.name) || SCRIPT_WRITES.has(tool.name))
  if (workspace) for (const tool of workspace.tools) register(tool, workspace.execute, true)

  const tools = [...entries.values()].map(({ tool }) => tool)
  const scripts = [...entries.values()].filter((entry) => entry.scripted).map(({ tool }) => tool)
  const discovery = toolDiscovery(
    tools,
    codeEnabled,
    codeEnabled && scriptOnly ? new Set(scripts.map((t) => t.name)) : new Set(),
    (task.runState.discovered ??= new Set()),
  )
  if (discovery?.tool) {
    register(discovery.tool, discovery.execute, false)
    tools.push(discovery.tool)
  }
  const dispatch: Dispatch = async (block, signal, notify) => {
    const entry = entries.get(block.name)
    if (!entry || (notify && !entry.scripted)) throw new Error('Tool unavailable for this run.')
    signal.throwIfAborted()
    const started = Date.now()
    const frameId = (block.input as { frame_id?: unknown } | null)?.frame_id
    const frame = typeof frameId === 'string' && /^[\w-]{1,100}$/.test(frameId) ? ' frame=' + frameId : ''
    task.runState.trace?.record('tool-start', { tool: entry.tool.name, source: notify ? 'script' : 'direct' })
    const settled = notify && (await nested?.(block))
    let result: Reply | undefined
    try {
      signal.throwIfAborted()
      result = await entry.run(block, signal, notify)
    } finally {
      await settled?.(!result || !!result.is_error)
      task.runState.trace?.record('tool', {
        tool: entry.tool.name,
        source: notify ? 'script' : 'direct',
        error: !result || !!result.is_error,
        durationMs: Date.now() - started,
      })
    }
    console.log(
      `[resident] tool canvas=${task.canvasId} name=${block.name}${frame} outcome=${result.is_error ? 'error' : 'ok'} durationMs=${Date.now() - started} source=${notify ? 'code_mode' : 'direct'}`,
    )
    return result
  }
  const codeMode: ScopedCodeMode<Blocks> | undefined = codeEnabled
    ? {
        tools: scripts,
        inlineTools: FREQUENT,
        parallelRead: (name) => PARALLEL_READS.has(name),
        instructions:
          'Frame creation returns {id, name, width, height, updatedAt}. ' +
          'A script starts only after you finish writing it. Write a ready screen or section to the canvas in the same script that builds it. Generate the next substantial part in a separate call, reusing shared code and IDs with store and load. ' +
          (task.runState.vision
            ? 'Image tools automatically attach pixels to the model response and return text or metadata to JavaScript. Up to 12 images and 8 MiB encoded per program.'
            : ''),
        timeoutMs: 60000,
        begin: () => scriptInvocation(task.runState, dispatch),
      }
    : undefined
  return { tools, execute: dispatch, codeMode, visible: discovery?.visible }
}
