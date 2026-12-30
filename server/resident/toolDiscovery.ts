import type Anthropic from '@anthropic-ai/sdk'
import type { AgentTurnRequest } from '../agentModel.ts'

const DISCOVER = 'discover_tools'
const CORE = new Set(['code_mode', DISCOVER, 'finish_without_changes', 'set_status', 'import_webpage'])
const FREQUENT = new Set([
  'get_canvas',
  'list_frames',
  'get_frame_html',
  'inspect_frame',
  'create_frame',
  'edit_frame_html',
  'set_frame_html',
  'screenshot_frame',
  'workspace_exec',
  'workspace_process',
])

/** Discovery changes what the model sees, never what the host authorizes.
 * Rebuild the active set from successful discoveries in retained history so
 * retries and resumed sessions see the same schemas without a second store. */
export function toolDiscovery(tools: readonly Anthropic.Tool[], codeEnabled: boolean, scriptOnly: boolean) {
  const initial = (name: string) => CORE.has(name) || (!(codeEnabled && scriptOnly) && FREQUENT.has(name))
  const deferred = tools.filter((tool) => !initial(tool.name))
  if (!deferred.length) return
  const byName = new Map(deferred.map((tool) => [tool.name, tool]))
  const catalog = {
    tools: deferred.map(({ name, description, input_schema }) => ({ name, description, inputSchema: input_schema })),
    namespaces: [],
  }
  const tool: Anthropic.Tool = {
    name: DISCOVER,
    description:
      'Load direct tool definitions for subsequent turns. Supply up to eight exact names or search by keyword.' +
      (codeEnabled ? ' Use api() inside code_mode for script signatures.' : ''),
    input_schema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string', enum: [...byName.keys()] }, maxItems: 8 },
        query: { type: 'string', maxLength: 200 },
      },
      additionalProperties: false,
    },
  }
  async function execute(block: Anthropic.ToolUseBlockParam): Promise<Anthropic.ToolResultBlockParam> {
    const reply = { type: 'tool_result' as const, tool_use_id: block.id }
    const args = block.input as { names?: unknown; query?: unknown } | null
    const selected = new Set<string>()
    if (Array.isArray(args?.names)) {
      for (const name of args.names.slice(0, 8)) if (byName.has(name)) selected.add(name)
    }
    if (typeof args?.query === 'string' && args.query.trim() && args.query.length <= 200 && selected.size < 8) {
      const query = args.query.trim()
      if (byName.has(query)) selected.add(query)
      else {
        // Minimal builds may omit the optional Code Mode dependency.
        const search = await import('@punch-bot/codemode/discovery').catch(() => undefined)
        if (!search && !selected.size)
          return { ...reply, is_error: true, content: 'Use exact names from the tool list.' }
        const matches = search?.searchCatalog(catalog, query, Math.min(4, 8 - selected.size)) ?? []
        for (const match of matches) selected.add(match.name)
      }
    }
    if (!selected.size)
      return { ...reply, is_error: true, content: 'No matching deferred tools. Use listed names or a different query.' }
    return { ...reply, content: JSON.stringify({ loaded: [...selected] }) }
  }
  function visible(all: Anthropic.Tool[], messages: AgentTurnRequest['messages']) {
    const active = new Set<string>()
    const calls = new Set<string>()
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (block.type === 'tool_use' && block.name === DISCOVER) calls.add(block.id)
        if (
          block.type !== 'tool_result' ||
          !calls.has(block.tool_use_id) ||
          block.is_error ||
          typeof block.content !== 'string'
        )
          continue
        const { loaded } = JSON.parse(block.content)
        for (const name of loaded) if (byName.has(name)) active.add(name)
      }
    }
    // Append new definitions without reordering an existing prefix.
    return [...all.filter((t) => initial(t.name)), ...Array.from(active, (name) => byName.get(name)!)]
  }
  return { tool, execute, visible }
}
