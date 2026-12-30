import type Anthropic from '@anthropic-ai/sdk'

const DISCOVER = 'discover_tools'
const CORE = new Set(['code_mode', 'wait', DISCOVER, 'finish_without_changes', 'set_status', 'import_webpage'])
export const FREQUENT = new Set([
  'get_canvas',
  'list_frames',
  'get_frame_html',
  'inspect_frame',
  'create_frame',
  'append_frame_html',
  'edit_frame_html',
  'set_frame_html',
  'screenshot_frame',
  'workspace_exec',
  'workspace_process',
])

/** Retain only successful discoveries across compaction. A restored name
 * cannot authorize a tool outside this attempt's actual grant. */
export function toolDiscovery(
  tools: readonly Anthropic.Tool[],
  codeEnabled: boolean,
  nested: ReadonlySet<string>,
  loaded: Set<string>,
) {
  const initial = (name: string) => CORE.has(name) || (!nested.has(name) && FREQUENT.has(name))
  const deferred = tools.filter((tool) => !initial(tool.name) && !nested.has(tool.name))
  if (!deferred.length && !nested.size) return
  const byName = new Map(deferred.map((tool) => [tool.name, tool]))
  const catalog = {
    tools: deferred.map(({ name, description, input_schema }) => ({ name, description, inputSchema: input_schema })),
    namespaces: [],
  }
  const tool: Anthropic.Tool = {
    name: DISCOVER,
    description:
      'Load direct tool definitions for subsequent turns. Supply up to eight exact names or search by keyword.' +
      (codeEnabled ? ' Use ALL_TOOLS inside JavaScript for script tools.' : ''),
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
    for (const name of selected) loaded.add(name)
    return { ...reply, content: JSON.stringify({ loaded: [...selected] }) }
  }
  function visible(all: Anthropic.Tool[]) {
    const active = [...loaded].flatMap((name) => byName.get(name) ?? [])
    return [...all.filter((t) => initial(t.name)), ...active]
  }
  return { tool: deferred.length ? tool : undefined, execute, visible }
}
