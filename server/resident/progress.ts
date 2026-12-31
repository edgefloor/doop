import { isDeepStrictEqual } from 'node:util'
import { placeNewFrame } from '../../shared/frameFields.ts'
import { canvasPages, pageFrames } from '../../shared/pages.ts'
import { draftLabels, inspectDraft, watchesDraft } from './draftInput.ts'
import { readFocus } from '../agentFocus.ts'
import { CANVAS_READS } from './toolReads.ts'
import { narrateAgent } from '../actions.ts'
import { agentTouch } from '../actions/effects.ts'
import { htmlLoaded, loadedHtmlLength } from '../frameHtml.ts'
import { store } from '../store.ts'
import type { Actor, UpcomingFrame } from '../../shared/types.ts'
import type { CellObservation, OrbitProgress, ToolInputObserver } from '../../packages/orbit/index.ts'
import { createFrameInput, deliverableFrameIds, type RunState } from './runState.ts'

// Fallback for providers without input deltas and for ambiguous scripts.
const drafts: Record<string, string> = {
  web_search: 'Searching the web',
  discover_tools: 'Looking up tools',
  code_mode: 'Writing a script',
  wait: 'Waiting for script output',
  workspace_exec: 'Preparing a command',
  workspace_create_frame: 'Designing a new frame',
  create_frame: 'Designing a new frame',
  append_frame_html: 'Composing changes',
  workspace_write: 'Writing a file',
  workspace_set_frame_html: 'Composing changes',
  set_frame_html: 'Composing changes',
  edit_frame_html: 'Composing changes',
  append_frame_rewrite: 'Composing changes',
  create_component: 'Designing components',
  create_components: 'Designing components',
  update_component: 'Designing components',
}

// Check the current document. A collaborator can fill or delete a blank
// screen while a script is still being drafted.
function emptyFrames(state: RunState) {
  return deliverableFrameIds(state).filter((id) => {
    const frame = store.getFrame(id)
    return frame && htmlLoaded(frame) && !loadedHtmlLength(frame)
  }).length
}

function pending(count: number) {
  // Keep the count visible even in the single-line phone status.
  return count ? `${count} screen${count === 1 ? '' : 's'} pending · ` : ''
}

export function reportCell(canvasId: string, actor: Actor, state: RunState, event: CellObservation, live: boolean) {
  const empty = emptyFrames(state)
  state.trace?.record('cell', { ...event, emptyFrames: empty })
  if (!live || event.error || event.yielded || event.nestedCalls !== 0 || !event.sourceBytes) return
  agentTouch(
    canvasId,
    actor,
    undefined,
    empty ? pending(empty) + 'Script finished' : 'Script finished · No tools called',
  )
}

// On a blank page, design work can precede even the create call. On a
// populated page only an explicit create may propose an additional screen.
function upcomingFrames(
  canvasId: string,
  placement: RunState['placement'],
  draft: NonNullable<ReturnType<typeof inspectDraft>>,
  label: string,
) {
  if ('frameId' in draft || draft.kind === 'changes') return
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  const creates = 'creates' in draft ? draft.creates : undefined
  const pages = canvasPages(canvas)
  const boxes: UpcomingFrame[] = []
  for (const create of creates ?? [{}]) {
    const input = createFrameInput({ ...create, html: '' }, placement, canvas, boxes)
    const pageId = input.pageId ?? pages[0]!.id
    if (!pages.some((p) => p.id === pageId)) continue
    const frames = pageFrames(canvas, pageId)
    if (frames.length && !creates) return
    const { width, height } = input
    if (width <= 0 || height <= 0 || width > 100000 || height > 100000) continue
    const prior = boxes.filter((b) => b.pageId === pageId).map((b) => ({ ...b, createdAt: 0 }))
    const { x, y } = placeNewFrame(input, [...frames, ...prior], 0)
    boxes.push({ pageId, x, y, width, height, label: boxes.length ? 'Queued' : label })
  }
  return boxes.length ? boxes : undefined
}

export function draftProgress(
  canvasId: string,
  actor: Actor,
  canceled: () => boolean,
  trace?: RunState['trace'],
  placement?: RunState['placement'],
) {
  let current: symbol | undefined
  let lastUpdate = 0
  function observe(tool: string, turn?: number): ToolInputObserver | undefined {
    if (!watchesDraft(tool)) return
    const item = Symbol()
    const reported = new Set<string>()
    let source = ''
    let next = 0
    let batchSize = 0
    let previous: ReturnType<typeof inspectDraft>
    let closed = false
    function dispose() {
      closed = true
      source = ''
      if (current !== item) return
      current = undefined
      agentTouch(canvasId, actor, undefined, undefined, undefined, { release: item })
    }
    function sample(now: number, final = false) {
      const draft = inspectDraft(tool, source)
      if (!draft) {
        if (final) dispose()
        return
      }
      // Input is append-only. A later token split (e.g. after "await")
      // can hide already recognized calls from the parser for one sample.
      const count = 'creates' in draft && draft.creates ? draft.creates.length : 0
      if (!final && count < batchSize) return
      if (current === item && now - lastUpdate < 800 && isDeepStrictEqual(previous, draft)) return
      previous = draft
      batchSize = count
      const id = 'frameId' in draft ? draft.frameId : undefined
      const target = id && store.getFrame(id)
      const frame = target && target.canvasId === canvasId && !target.hidden ? target : undefined
      const label = draftLabels[draft.kind] + '…'
      const key = draft.kind + ':' + count
      if (!reported.has(key)) {
        reported.add(key)
        trace?.record('draft-activity', { turn, draftKind: draft.kind, predictedFrames: count, final })
      }
      current = item
      lastUpdate = now
      agentTouch(canvasId, actor, undefined, label, undefined, {
        item,
        frameId: frame?.id,
        upcoming: upcomingFrames(canvasId, placement, draft, label),
      })
    }
    return {
      dispose,
      push(delta) {
        if (closed) return
        if (canceled()) return dispose()
        if (source.length + delta.length > 49152) {
          closed = true
          source = ''
          return
        }
        source += delta
        const now = Date.now()
        // Short batches can finish between timed samples. Catch the start of
        // a call, its options and the end of each statement as they arrive.
        if (now < next && !(source.length <= 2048 && /[(){};\n]/.test(delta))) return
        next = now + 800
        sample(now)
      },
      complete(input) {
        if (closed) return
        if (canceled()) return dispose()
        if (input.length <= 49152) {
          source = input
          sample(Date.now(), true)
        }
        source = ''
        closed = true
      },
    }
  }
  // Fall back to the normal progress heartbeat if sampling stops, including
  // when a long script outgrows the private parser's memory budget.
  return { observe, active: () => current !== undefined && Date.now() - lastUpdate < 2000 }
}

// Refresh only the presence line. A long draft must not evict real actions
// from the bounded run history with one entry per progress update.
export function reportProgress(canvasId: string, actor: Actor, state: RunState, event: OrbitProgress) {
  const { tool: name, turn } = event
  if (event.phase === 'tool-start') {
    if (name === 'code_mode') agentTouch(canvasId, actor, undefined, 'Running the script…')
    return
  }
  if (event.phase === 'tool-draft') state.trace?.record('tool-draft', { turn, tool: name })
  if (!Object.hasOwn(drafts, name)) return
  const label = (name === 'code_mode' ? pending(emptyFrames(state)) : '') + drafts[name]
  // Generic byte progress has no reliable target.
  if (event.phase === 'tool-draft') {
    narrateAgent(canvasId, actor, label + '…')
    return
  }
  const { bytes } = event
  const size = bytes < 1000 ? bytes + ' B' : (bytes / 1000).toFixed(1) + ' KB'
  agentTouch(canvasId, actor, undefined, label + ' · ' + size)
}

// Keep presence live while a provider is silent, without emitting dozens
// of history events or suggesting that any canvas write has happened.
export function modelWait(canvasId: string, actor: Actor, started: number, initial: boolean) {
  const status = 'Waiting for the model · ' + Math.floor((Date.now() - started) / 1000) + 's'
  if (initial) narrateAgent(canvasId, actor, status)
  else agentTouch(canvasId, actor, undefined, status)
}

const operations: Record<string, string> = {
  test_prototype: 'Testing prototype interactions',
  get_prototype: 'Checking screen connections',
  workspace_browser: 'Inspecting in Chromium',
  workspace_exec: 'Running a command',
  workspace_process: 'Checking command output',
  workspace_image: 'Examining an image',
  workspace_download: 'Copying an asset to the workspace',
  workspace_read: 'Reading a file',
  workspace_write: 'Writing a file',
  view_website: 'Reading the website',
  import_webpage: 'Importing the website',
  generate_image: 'Generating an image',
  read_file: 'Reading an asset',
  list_files: 'Checking files',
  list_frames: 'Reviewing the frames',
  get_canvas: 'Reviewing the canvas',
  get_guidelines: 'Reading the guidelines',
  list_guidelines: 'Checking the guidelines',
  search_images: 'Searching for images',
  search_icons: 'Searching for icons',
  search_logos: 'Searching for logos',
  search_inspiration: 'Looking for references',
  copy_image_to_canvas: 'Adding an image',
  get_tokens: 'Reading design tokens',
  set_tokens: 'Updating design tokens',
  create_tokens: 'Creating design tokens',
  list_components: 'Reviewing components',
  get_component: 'Reading a component',
  screenshot_component: 'Checking a component',
  create_component: 'Building a component',
  create_components: 'Building components',
  update_component: 'Updating a component',
  update_instances: 'Updating component instances',
  create_frame: 'Building a new frame',
  create_canvas_page: 'Adding a page',
  set_page_background: 'Updating the page background',
}

const frameActions: Record<string, string> = {
  workspace_get_frame: 'Reading',
  get_frame_html: 'Reading',
  get_frame_images: 'Checking images in',
  get_frame_version: 'Reading a version of',
  list_frame_versions: 'Checking versions of',
  inspect_frame: 'Inspecting',
  screenshot_frame: 'Checking',
  edit_frame_html: 'Editing',
  set_frame_html: 'Updating',
  update_frame: 'Updating',
  append_frame_html: 'Streaming into',
  append_frame_rewrite: 'Rewriting',
  commit_frame_rewrite: 'Updating',
  export_frame: 'Exporting',
  export_layer: 'Exporting a layer in',
}

// Direct and scripted calls reach this point through the same dispatcher.
export function showOperation(canvasId: string, actor: Actor, name: string, frameId?: string, imageCount = 0) {
  if (Object.hasOwn(frameActions, name)) {
    const frame = frameId && store.getFrame(frameId)
    if (!frame || frame.canvasId !== canvasId) return
    const title = frame.name.replace(/\s+/g, ' ').trim().slice(0, 80)
    const reading =
      CANVAS_READS.has(name) || name === 'workspace_get_frame' || name === 'export_frame' || name === 'export_layer'
    return narrateAgent(
      canvasId,
      actor,
      frameActions[name] + (title ? ' “' + title + '”' : ' the frame') + '…',
      frame.id,
      reading ? readFocus(frame) : undefined,
    )
  } else if (name === 'workspace_upload' || name === 'upload_asset') {
    narrateAgent(canvasId, actor, imageCount ? `Preparing assets · ${imageCount} imported` : 'Preparing assets…')
  } else if (Object.hasOwn(operations, name)) {
    narrateAgent(canvasId, actor, operations[name] + '…')
  }
}
