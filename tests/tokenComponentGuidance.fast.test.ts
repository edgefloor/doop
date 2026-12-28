import { describe, expect, it } from 'vitest'
import { CANVAS_CONTEXT, INSPIRATION_DESCRIPTION, TONDO_GUIDE, guideFor } from '../server/guide'
import { RESIDENT_TOOLS, systemFor } from '../server/resident'
import { AGENT_ROLES } from '../shared/agents'

describe('optional design guidance', () => {
  it('keeps canvas constraints and leaves creative decisions to the model', () => {
    for (const prompt of [TONDO_GUIDE, ...AGENT_ROLES.map((role) => systemFor(role))]) {
      expect(prompt).toContain(CANVAS_CONTEXT)
      expect(prompt).toContain('data-tondo-*')
      expect(prompt).toContain('Never invent endorsements')
      expect(prompt).not.toMatch(/before the first frame|first instinct|pick ONE exemplar|Tokens first|deliver TWO/i)
    }
    expect(guideFor('redesigns')).toContain('requested scope and number')
    expect(guideFor('images')).not.toContain('invented quotes')
  })

  it('keeps the inspiration catalog optional on both surfaces', async () => {
    const { buildMcpServer } = await import('../server/mcp')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const server = buildMcpServer('Test Owner', 'test-owner-id')
    const client = new Client({ name: 'guidance-test', version: '1.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(b)
    await client.connect(a)
    const { tools } = await client.listTools()
    await client.close()
    for (const catalog of [tools, RESIDENT_TOOLS]) {
      expect(catalog.find((tool) => tool.name === 'search_inspiration')?.description).toBe(INSPIRATION_DESCRIPTION)
      for (const tool of catalog)
        expect(tool.description).not.toMatch(/required inspiration|before the first screen|create it first/i)
    }
  })
})
