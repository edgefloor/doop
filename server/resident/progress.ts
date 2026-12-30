import { narrateAgent } from '../actions.ts'
import { store } from '../store.ts'
import type { Actor } from '../../shared/types.ts'

// Only fixed labels reach the room. A stream can still fail, be stopped or
// produce invalid arguments. Never run a tool or display its draft input here.
export function drafting(canvasId: string, actor: Actor, name: string) {
  switch (name) {
    case 'web_search':
      narrateAgent(canvasId, actor, 'Searching the web…')
      break
    case 'discover_tools':
      narrateAgent(canvasId, actor, 'Looking up tools…')
      break
    case 'code_mode':
      narrateAgent(canvasId, actor, 'Preparing a script…')
      break
    case 'workspace_exec':
      narrateAgent(canvasId, actor, 'Preparing a command…')
      break
    case 'workspace_create_frame':
    case 'create_frame':
      narrateAgent(canvasId, actor, 'Designing a new frame…', null)
      break
    case 'workspace_write':
    case 'workspace_set_frame_html':
    case 'set_frame_html':
    case 'edit_frame_html':
    case 'append_frame_rewrite':
      narrateAgent(canvasId, actor, 'Composing changes…')
      break
    case 'create_component':
    case 'create_components':
    case 'update_component':
      narrateAgent(canvasId, actor, 'Designing components…')
      break
  }
}

// Also covers non-streaming providers, scripts and desktop harnesses.
export function showOperation(canvasId: string, actor: Actor, name: string, frameId?: string, imageCount = 0) {
  switch (name) {
    case 'workspace_browser':
      narrateAgent(canvasId, actor, 'Inspecting in Chromium…')
      break
    case 'workspace_exec':
    case 'workspace_process':
      narrateAgent(canvasId, actor, 'Running a command…')
      break
    case 'workspace_image':
    case 'workspace_get_frame':
    case 'workspace_download':
    case 'workspace_read':
    case 'workspace_write':
      narrateAgent(canvasId, actor, 'Working with files…')
      break
    case 'view_website':
    case 'import_webpage':
      narrateAgent(canvasId, actor, 'Reading the website…')
      break
    case 'generate_image':
      narrateAgent(canvasId, actor, 'Generating an image…')
      break
    case 'workspace_upload':
    case 'upload_asset':
      narrateAgent(canvasId, actor, imageCount ? `Preparing assets · ${imageCount} imported` : 'Preparing assets…')
      break
    case 'read_file':
    case 'list_files':
      narrateAgent(canvasId, actor, 'Checking files…')
      break
    case 'create_frame':
      narrateAgent(canvasId, actor, 'Building a new frame…', null)
      break
    case 'inspect_frame':
    case 'screenshot_frame':
    case 'edit_frame_html':
    case 'set_frame_html':
    case 'commit_frame_rewrite': {
      const frame = frameId && store.getFrame(frameId)
      if (!frame || frame.canvasId !== canvasId) return
      const checking = name === 'inspect_frame' || name === 'screenshot_frame'
      narrateAgent(canvasId, actor, checking ? 'Checking the design…' : 'Updating the design…', frame.id)
    }
  }
}
