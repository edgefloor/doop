import { readFocus } from '../agentFocus.ts'
import { CANVAS_READS } from './toolReads.ts'
import { narrateAgent } from '../actions.ts'
import { agentTouch } from '../actions/effects.ts'
import { store } from '../store.ts'
import type { Actor } from '../../shared/types.ts'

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

export function drafting(canvasId: string, actor: Actor, name: string) {
  if (Object.hasOwn(drafts, name)) narrateAgent(canvasId, actor, drafts[name] + '…')
}

// Refresh only the presence line. A long draft must not evict real actions
// from the bounded run history with one entry per progress update.
export function draftProgress(canvasId: string, actor: Actor, name: string, bytes: number) {
  if (!Object.hasOwn(drafts, name)) return
  const size = bytes < 1000 ? bytes + ' B' : (bytes / 1000).toFixed(1) + ' KB'
  agentTouch(canvasId, actor, undefined, drafts[name] + ' · ' + size)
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
