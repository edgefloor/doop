import type { Request, Response } from 'express'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type ContentBlock } from '@modelcontextprotocol/sdk/types.js'
import { managedHarnessRuns } from './managedHarnessRuns.ts'
import { store } from './store.ts'
import { canEditCanvas } from './access.ts'
import { isBanned } from './auth.ts'

/** Run-scoped capability; Provider credentials never reach Tondo's web server. */
export async function handleManagedHarnessMcp(req: Request, res: Response) {
  const id = typeof req.params.id === 'string' ? req.params.id : ''
  const token = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
  const run = managedHarnessRuns.authorized(id, token)
  const canExecute = async () => {
    if (!run || !managedHarnessRuns.authorized(id, token)) return false
    const canvas = await store.load(run.request.canvasId)
    return !!canvas && (await canEditCanvas(run.userId, canvas)) && !(await isBanned(run.userId))
  }
  if (!run || !(await canExecute())) {
    res.status(403).json({ error: 'Managed run unavailable' })
    return
  }
  if (req.method !== 'POST') {
    res.status(405).end()
    return
  }
  const server = new Server({ name: 'tondo', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: run.request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const result = await managedHarnessRuns.execute(id, token, params.name, params.arguments ?? {}, canExecute)
    const content: ContentBlock[] = []
    if (typeof result.content === 'string') content.push({ type: 'text', text: result.content })
    else
      for (const block of result.content ?? []) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text })
        else if (block.type === 'image' && block.source.type === 'base64') {
          content.push({ type: 'image', data: block.source.data, mimeType: block.source.media_type })
        }
      }
    return { content, isError: !!result.is_error }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
}
