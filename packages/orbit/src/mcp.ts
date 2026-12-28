import type { Media, OrbitOptions } from './agent.ts'
import type { Tool } from './index.ts'

export interface McpOptions {
  url: string
  token?: string
  /** Only these names will be visible to the model and its scripts. */
  tools: string[]
}

export interface McpConnection extends Pick<OrbitOptions, 'execute' | 'codeMode'> {
  tools: Tool[]
  close(): Promise<void>
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Connect to a trusted Streamable HTTP server. The SDK is an optional peer. */
export async function connectMcp(options: McpOptions, signal?: AbortSignal): Promise<McpConnection> {
  const names = new Set(options.tools)
  if (!names.size || names.has('code_mode')) throw new Error('Select at least one MCP tool and omit code_mode.')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js')
  const client = new Client({ name: 'orbit', version: '0.1.0' })
  const close = () => client.close()
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(options.url), {
        requestInit: { headers: options.token ? { Authorization: `Bearer ${options.token}` } : {} },
      }),
      { signal },
    )
    const tools: Tool[] = []
    let cursor: string | undefined
    do {
      const page = await client.listTools({ cursor }, { signal })
      for (const { name, description, inputSchema } of page.tools)
        if (names.has(name)) tools.push({ name, description, input_schema: inputSchema })
      cursor = page.nextCursor
    } while (cursor && tools.length < names.size)
    for (const name of names)
      if (!tools.some((tool) => tool.name === name)) throw new Error(`MCP tool unavailable: ${name}`)

    const call = async (name: string, input: unknown, signal: AbortSignal) => {
      if (!names.has(name) || !input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Invalid MCP tool call.')
      const result = CallToolResultSchema.parse(
        await client.callTool({ name, arguments: input as Record<string, unknown> }, undefined, { signal }),
      )
      const content: Media = []
      for (const part of result.content) {
        if (part.type === 'text') content.push({ type: 'text', text: part.text })
        else if (
          part.type === 'image' &&
          (part.mimeType === 'image/png' ||
            part.mimeType === 'image/jpeg' ||
            part.mimeType === 'image/webp' ||
            part.mimeType === 'image/gif')
        )
          content.push({ type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } })
        else content.push({ type: 'text', text: `[${part.type} omitted]` })
      }
      if (!content.length) content.push({ type: 'text', text: JSON.stringify(result.structuredContent ?? null) })
      return { content, is_error: !!result.isError }
    }
    return {
      tools,
      close,
      execute: (block, signal) => call(block.name, block.input, signal),
      codeMode: {
        tools,
        async execute(name, input, signal, notify) {
          const result = await call(name, input, signal)
          const parts = result.content.map((part) =>
            part.type === 'text' ? part.text : '[image omitted, call this tool directly to view it]',
          )
          if (result.is_error) throw new Error(parts.join('\n'))
          // Only separate an unambiguous JSON answer followed by prose.
          if (notify && parts.length > 1 && result.content.every((part) => part.type === 'text')) {
            const primary = parseJson(parts[0]!)
            const rest = parts.slice(1)
            if (primary !== undefined && rest.every((part) => parseJson(part) === undefined)) {
              const notice = rest.join('\n').trim()
              if (notice) notify(notice)
              return primary
            }
          }
          const text = parts.join('\n')
          const value = parseJson(text)
          return value === undefined ? text : value
        },
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
