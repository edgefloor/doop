// Rendering, verification, imports and mutations all need ordered access.
export const PARALLEL_READS: ReadonlySet<string> = new Set([
  'get_frame_html',
  'get_frame_images',
  'get_frame_version',
  'list_frame_versions',
  'list_files',
  'read_file',
  'list_fonts',
  'get_guidelines',
  'list_guidelines',
  'search_icons',
  'search_logos',
  'search_images',
  'search_inspiration',
  'list_backgrounds',
])

// A read can require serialization (for example, rendering a frame) and
// still be safe to interrupt. External reports and exports stay out.
export const CANVAS_READS: ReadonlySet<string> = new Set([
  ...PARALLEL_READS,
  'list_frames',
  'get_canvas',
  'get_markup_guide',
  'inspect_frame',
  'screenshot_frame',
  'get_prototype',
  'test_prototype',
  'list_components',
  'get_component',
  'screenshot_component',
  'get_tokens',
])

export function restartableRead(name: string) {
  return name === 'discover_tools' || CANVAS_READS.has(name) || name === 'workspace_read' || name === 'workspace_image'
}
