import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { PROTOTYPE_CHECK_DESCRIPTION, TOOL_SHAPES } from '../../agentToolShapes.ts'
import { agentName, type ToolContext } from '../context.ts'

export function registerPageTools(server: McpServer, ctx: ToolContext): void {
  const { sharedHandler } = ctx

  server.registerTool(
    'set_canvas_pages',
    {
      title: 'Set canvas pages',
      description:
        'Rename, reorder or delete canvas pages by sending the complete ordered page list back (read get_canvas first; keep the ids it returned). To add a page, call create_canvas_page instead. A page containing frames cannot be deleted: move its frames with update_frame first.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_canvas_pages,
        agent_name: agentName,
      },
    },
    sharedHandler('set_canvas_pages'),
  )

  server.registerTool(
    'create_canvas_page',
    {
      title: 'Create a canvas page',
      description:
        'Add a new, empty page at the end of a canvas and get its id back. Use a page when a body of work deserves its own board — a second product surface, a platform (web vs. mobile), a round of explorations — and a frame when it is one screen. Then pass the returned page id as pageId to create_frame; get_canvas with page_id shows what is on it.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.create_canvas_page,
        agent_name: agentName,
      },
    },
    sharedHandler('create_canvas_page'),
  )

  server.registerTool(
    'set_page_background',
    {
      title: 'Set a page background color',
      description: 'Set a page background hex color, or null for the default theme paper.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_page_background,
        agent_name: agentName,
      },
    },
    sharedHandler('set_page_background'),
  )

  server.registerTool(
    'set_canvas_thumbnail',
    {
      title: 'Set the canvas thumbnail',
      description: 'Set the canvas preview thumbnail frame, or null for the default.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_canvas_thumbnail,
        agent_name: agentName,
      },
    },
    sharedHandler('set_canvas_thumbnail'),
  )

  server.registerTool(
    'test_prototype',
    {
      title: 'Test prototype interactions',
      description: PROTOTYPE_CHECK_DESCRIPTION,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), ...TOOL_SHAPES.test_prototype, agent_name: agentName },
    },
    sharedHandler('test_prototype'),
  )

  server.registerTool(
    'get_prototype',
    {
      title: 'Read a canvas prototype',
      description:
        'List the clickable-prototype wiring of a canvas: each page with its prototype_url and flow start frame, and a page of interactions with its trigger, action and target. Interactions are attributes on the triggering element in frame HTML, written with edit_frame_html: data-tondo-on (click | hover | press | delay:<ms> | key:<Key>) and data-tondo-action (navigate:<frameId> | back | overlay:<frameId> | swap-overlay:<frameId> | close-overlay | scroll-to:<selector> | url:<https url>), optionally data-tondo-transition and data-tondo-duration, and for overlays data-tondo-overlay-position, -offset, -close-outside and -backdrop; the guide\'s "Prototypes" section has the full syntax. Interactions whose target frame does not exist are flagged with a problem; fix them with edit_frame_html.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), ...TOOL_SHAPES.get_prototype, agent_name: agentName },
    },
    sharedHandler('get_prototype'),
  )

  server.registerTool(
    'set_prototype_start',
    {
      title: 'Set a prototype flow start',
      description:
        "Choose the frame a page's clickable prototype starts on. Share the returned prototype_url to open that page at its flow start. Pass frame_id null to clear it — the flow then starts on the page's top-left frame.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_prototype_start,
        agent_name: agentName,
      },
    },
    sharedHandler('set_prototype_start'),
  )
}
