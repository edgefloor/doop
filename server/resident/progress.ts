import { isDeepStrictEqual } from 'node:util'
import { placeNewFrame } from '../../shared/frameFields.ts'
import { canvasPages, pageFrames } from '../../shared/pages.ts'
import { inspectDraft, watchesDraft } from './draftInput.ts'
import { readFocus } from '../agentFocus.ts'
import { CANVAS_READS } from './toolReads.ts'
import { recordStatus } from '../orbit/activity.ts'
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
  workspace_create_frame: 'Creating a screen',
  create_frame: 'Creating a screen',
  append_frame_html: 'Updating the design',
  workspace_set_frame_html: 'Updating the design',
  set_frame_html: 'Updating the design',
  edit_frame_html: 'Updating the design',
  append_frame_rewrite: 'Updating the design',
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

export function reportCell(state: RunState, event: CellObservation) {
  state.trace?.record('cell', { ...event, emptyFrames: emptyFrames(state) })
}

// Only explicit creates with resolved geometry belong on the canvas. A
// design helper may produce an asset, update an existing frame or do neither.
function upcomingFrames(
  canvasId: string,
  placement: RunState['placement'],
  draft: NonNullable<ReturnType<typeof inspectDraft>>,
  placed: readonly UpcomingFrame[] = [],
) {
  if (!('creates' in draft) || !draft.creates?.length) return
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  const pages = canvasPages(canvas)
  // Once displayed, a box stays put even if collaborators move nearby
  // frames while more calls in the same batch are being written.
  const boxes = [...placed]
  for (const create of draft.creates.slice(placed.length)) {
    // An unknown predecessor makes every following auto-position uncertain.
    if (create.unresolved || !create.width || !create.height) break
    const input = createFrameInput({ ...create, html: '' }, placement, canvas, boxes)
    const pageId = input.pageId ?? pages[0]!.id
    if (!pages.some((p) => p.id === pageId)) break
    const frames = pageFrames(canvas, pageId)
    const { width, height } = input
    if (width <= 0 || height <= 0 || width > 100000 || height > 100000) break
    const prior = boxes.filter((b) => b.pageId === pageId).map((b) => ({ ...b, createdAt: 0 }))
    const { x, y } = placeNewFrame(input, [...frames, ...prior], 0)
    boxes.push({ pageId, x, y, width, height, label: boxes.length ? 'Queued' : 'Creating a screen…' })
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
    let boxes: UpcomingFrame[] | undefined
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
      const key = draft.kind + ':' + count
      if (!reported.has(key)) {
        reported.add(key)
        trace?.record('draft-activity', { turn, draftKind: draft.kind, predictedFrames: count, final })
      }
      // Helpers identify the kind of work, not a particular frame. The room
      // can label a pending reservation without inventing a new destination.
      const activity =
        draft.kind === 'illustration'
          ? 'Drawing illustrations…'
          : draft.kind === 'styles'
            ? 'Styling the screens…'
            : draft.kind === 'layout'
              ? 'Building the layout…'
              : undefined
      if (!count && !frame && !activity) return
      if (count > (boxes?.length ?? 0)) boxes = upcomingFrames(canvasId, placement, draft, boxes)
      current = item
      lastUpdate = now
      const status = frame
        ? frameStatus(!htmlLoaded(frame) || loadedHtmlLength(frame) ? 'Updating' : 'Designing', frame.name)
        : count > 1
          ? `Creating ${count} screens…`
          : count
            ? 'Creating a screen…'
            : undefined
      agentTouch(canvasId, actor, undefined, status, undefined, {
        item,
        helper: status ? undefined : activity,
        frameId: frame?.id,
        upcoming: boxes,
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
        if (now < next && !(source.length <= 2048 && /[(){};,:\n]/.test(delta))) return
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
  return { observe }
}

// Bytes, script execution and provider waits are liveness signals. Preserve
// the last human-facing update until there's a concrete operation to show.
export function reportProgress(canvasId: string, actor: Actor, state: RunState, event: OrbitProgress) {
  const { tool: name, turn } = event
  if (event.phase === 'tool-draft') {
    state.trace?.record('tool-draft', { turn, tool: name })
    if (Object.hasOwn(drafts, name)) return narrateAgent(canvasId, actor, drafts[name] + '…')
  }
  agentTouch(canvasId, actor)
}

const operations: Record<string, string> = {
  test_prototype: 'Testing prototype interactions',
  get_prototype: 'Checking screen connections',
  workspace_browser: 'Checking the design in a browser',
  workspace_image: 'Examining an image',
  workspace_download: 'Preparing an asset',
  workspace_read: 'Reading a file',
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
  create_frame: 'Creating a screen',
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
  append_frame_html: 'Updating',
  append_frame_rewrite: 'Rewriting',
  commit_frame_rewrite: 'Updating',
  export_frame: 'Exporting',
  export_layer: 'Exporting a layer in',
}

function frameStatus(action: string, name: string) {
  const title = name.replace(/\s+/g, ' ').trim().slice(0, 80)
  return action + (title ? ' “' + title + '”' : ' the screen') + '…'
}

// Direct and scripted calls reach this point through the same dispatcher.
export function showOperation(
  canvasId: string,
  actor: Actor,
  block: { name: string; id: string },
  frameId?: string,
  imageCount = 0,
) {
  const { name, id } = block
  function announce(status: string, target?: string, focus?: Parameters<typeof agentTouch>[4]) {
    // The activity history keeps even the short, navigable steps that
    // finish before their temporary label would be readable on the canvas.
    recordStatus(actor, status, target)
    const reportPoint = agentTouch(canvasId, actor, target, status, focus, { operation: id })
    return { reportPoint, finish: () => agentTouch(canvasId, actor, undefined, undefined, undefined, { settled: id }) }
  }
  if (Object.hasOwn(frameActions, name)) {
    const frame = frameId && store.getFrame(frameId)
    if (!frame || frame.canvasId !== canvasId) return
    const reading =
      CANVAS_READS.has(name) || name === 'workspace_get_frame' || name === 'export_frame' || name === 'export_layer'
    return announce(frameStatus(frameActions[name]!, frame.name), frame.id, reading ? readFocus(frame) : undefined)
  } else if (name === 'workspace_upload' || name === 'upload_asset') {
    return announce(imageCount ? `Preparing assets · ${imageCount} imported` : 'Preparing assets…')
  } else if (Object.hasOwn(operations, name)) {
    return announce(operations[name] + '…')
  }
}
