import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { GUIDE_TOPIC_SUMMARIES, GUIDE_TOPICS, INSPIRATION_DESCRIPTION, guideFor } from '../../guide.ts'
import {
  describeInspiration,
  INSPIRATION_NO_MATCH_NOTE,
  INSPIRATION_UNAVAILABLE_NOTE,
  INSPIRATION_USAGE_NOTE,
  inspirationSearchEnabled,
  searchInspiration,
} from '../../inspiration.ts'
import * as imageSearch from '../../imageSearch.ts'
import { extensions } from '../../extensions.ts'
import { frameListParameters, frameListDescription, listResidentFrames } from '../../residentFrames.ts'
import { text, err } from '../responses.ts'
import { searches } from '../rateLimits.ts'
import { agentName, type ToolContext } from '../context.ts'

/** What this server's integrations add to the main guide. */
function extensionGuideLines(): string[] {
  return extensions.flatMap((extension) => extension.mcpGuideLines ?? [])
}

export function registerDiscoveryTools(server: McpServer, ctx: ToolContext): void {
  const { ownerId, actorFrom, roleOn, canvasFor, noCanvas, withFeedbackNotice } = ctx

  server.registerTool(
    'get_guide',
    {
      title: 'Read the Tondo agent guide',
      description: `Optional Tondo reference. Available topics: ${GUIDE_TOPICS.map(
        (topic) => `"${topic}" (${GUIDE_TOPIC_SUMMARIES[topic]})`,
      ).join('; ')}.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        topic: z.enum(GUIDE_TOPICS).describe('Guide topic to load'),
      },
    },
    async ({ topic }) => {
      const guide = guideFor(topic, extensionGuideLines())
      if (topic !== 'export') return text(guide)
      const downloads = extensions.flatMap(({ publicFrameExport: file }) =>
        file ? [`format "${file.format}": ${file.description}`] : [],
      )
      return text([guide, ...downloads].join('\n'))
    },
  )

  server.registerTool(
    'list_frames',
    {
      title: 'List frames',
      description: frameListDescription,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), ...frameListParameters.shape },
    },
    async ({ canvas_id, ...input }, { signal }) => {
      const canvas = await canvasFor(canvas_id, 'view')
      if (!canvas) return noCanvas(canvas_id)
      const { image, ...listing } = await listResidentFrames(canvas, input, signal)
      const result = text(listing)
      if (!image) return result
      return {
        content: [
          ...result.content,
          { type: 'image' as const, data: image.toString('base64'), mimeType: 'image/jpeg' },
        ],
      }
    },
  )

  server.registerTool(
    'search_inspiration',
    {
      title: 'Search design inspiration',
      description: INSPIRATION_DESCRIPTION,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.search_inspiration,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, count, canvas_id, agent_name }) => {
      if (!inspirationSearchEnabled()) return text({ ok: true, results: [], note: INSPIRATION_UNAVAILABLE_NOTE })
      if (!searches.take(ownerId ?? agent_name)) return err('search rate limit — wait a minute')
      try {
        const results = await searchInspiration(query, count ?? 4)
        if (results.length === 0)
          return text({ ok: true, results: [], note: `No inspiration for "${query}" — ${INSPIRATION_NO_MATCH_NOTE}.` })
        const thumbs = await Promise.all(results.map((r) => imageSearch.fetchThumb(r.thumb_url)))
        type ResultBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        const content: ResultBlock[] = [
          {
            type: 'text' as const,
            text: `${results.length} exemplar(s) for "${query}" — study each thumbnail with its style facts:`,
          },
        ]
        results.forEach((r, i) => {
          const thumb = thumbs[i]
          if (thumb) content.push({ type: 'image' as const, data: thumb.data, mimeType: thumb.mime })
          content.push({ type: 'text' as const, text: describeInspiration(r, i) })
        })
        content.push({ type: 'text' as const, text: INSPIRATION_USAGE_NOTE })
        const result = { content }
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'inspiration search failed')
      }
    },
  )
}
