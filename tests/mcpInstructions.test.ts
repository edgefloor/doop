import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'
import { TONDO_GUIDE, GUIDE_TOPICS, guideFor } from '../server/guide.ts'
import { buildMcpServer, INSTRUCTIONS } from '../server/mcp.ts'

vi.mock('../server/db/persist.ts', () => ({ saveCanvas: () => {}, saveFrame: () => {}, saveActivity: () => {} }))

/* Clients cut what a server says in its handshake: Claude Code at 4,096 characters
   (2,048 in older versions), and ChatGPT reads the first 512 most. What does not fit was
   never read, so the instructions keep to the oldest cut and the rest lives in get_guide:
   an optional reference with topics for specific tasks. */

const OLDEST_CLAUDE_CODE_CUT = 2048
const MAIN_GUIDE_BUDGET = 5_000

async function connect() {
  const client = new Client({ name: 'instructions-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await buildMcpServer('Owner', 'owner').connect(b)
  await client.connect(a)
  return client
}

describe('server instructions', () => {
  it('fit the oldest Claude Code cut, as the handshake sends them', async () => {
    const client = await connect()
    const sent = client.getInstructions() ?? ''
    await client.close()
    expect(sent).toBe(INSTRUCTIONS)
    expect(sent.length).toBeLessThanOrEqual(OLDEST_CLAUDE_CODE_CUT)
  })

  it('make the optional guide discoverable without a compulsory first call', () => {
    expect(INSTRUCTIONS).not.toMatch(/must call|before using other/i)
    expect(INSTRUCTIONS.slice(0, 512)).toContain('get_guide({ topic: "tondo-instructions" })')
  })
})

describe('get_guide', () => {
  it('serves the Tondo guide through MCP', async () => {
    const client = await connect()
    const get = (topic: string) => client.callTool({ name: 'get_guide', arguments: { topic } })
    expect(JSON.stringify(await get('tondo-instructions'))).toContain('Tondo')
    await client.close()
  })

  it('keeps the main guide within its budget and points at every other topic', () => {
    expect(TONDO_GUIDE.length).toBeLessThanOrEqual(MAIN_GUIDE_BUDGET)
    for (const topic of GUIDE_TOPICS.filter((t) => t !== 'tondo-instructions')) {
      expect(TONDO_GUIDE).toContain(`**${topic}**`)
    }
  })

  it('lists the public Orbit handle in the team guide', () => {
    const guide = guideFor('comments-and-agents')
    expect(guide).toContain('**Orbit** (@orbit)')
    expect(guide).not.toContain('@tondo')
  })

  it('serves every topic, and its description names them', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    const description = tools.find((tool) => tool.name === 'get_guide')?.description ?? ''
    for (const topic of GUIDE_TOPICS) {
      expect(description).toContain(`"${topic}"`)
      const result = (await client.callTool({ name: 'get_guide', arguments: { topic } })) as {
        content: { text: string }[]
      }
      expect(result.content[0]!.text.startsWith(guideFor(topic))).toBe(true)
    }
    await client.close()
  })

  it('adds the server’s integrations to the main guide only', () => {
    const lines = ['- Linear: list_linear_issues discovers open tickets.']
    expect(guideFor('tondo-instructions', lines)).toContain('## Integrations on this server')
    expect(guideFor('tondo-instructions', lines)).toContain(lines[0])
    expect(guideFor('images', lines)).not.toContain(lines[0])
  })
})
