import { readFocus } from '../agentFocus.ts'
import { CANVAS_READS } from './toolReads.ts'
import { narrateAgent } from '../actions.ts'
import { agentTouch } from '../actions/effects.ts'
import { htmlLoaded, loadedHtmlLength } from '../frameHtml.ts'
import { store } from '../store.ts'
import type { Actor } from '../../shared/types.ts'
import type { CellObservation, OrbitProgress } from '../../packages/orbit/index.ts'
import { deliverableFrameIds, type RunState } from './runState.ts'

// A draft is not executable. Never parse guesses about its target or show
// arguments, scripts, paths or model reasoning in shared presence.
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
  // Only an actual host call can bind an execution to a particular screen.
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
