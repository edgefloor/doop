// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConnectionsDashboard } from '../src/components/ConnectionsDashboard'
import { Hosted } from '../src/lib/tondo'
import type { McpConnectionInfo } from '../src/lib/api'

const api = vi.hoisted(() => ({
  req: vi.fn(),
  listMcpConnections: vi.fn(),
  disconnectMcpClient: vi.fn(),
  listAgentKeys: vi.fn(),
  createAgentKey: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({ api, req: api.req, errorMessage: (_: unknown, fallback: string) => fallback }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/components/ModelAccount', () => ({ ModelAccountPanel: () => 'Provider settings' }))
vi.mock('../src/components/ConnectModal', () => ({ ConnectModal: () => 'Client picker' }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const hosted = {
  org: { id: 'b', name: 'Bravo', role: 'member', capacity: 2 },
  config: { hosted: true, mcp: 'https://tondo.example/mcp', source: '', join: '', manage: '', support: '' },
}
const client: McpConnectionInfo = {
  clientId: 'original',
  name: 'Codex',
  connectedAt: Date.now(),
  lastUsedAt: null,
  organization: { id: 'a', name: 'Alpha' },
  scopes: ['openid', 'offline_access'],
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  api.req.mockResolvedValue({ admin: false, workers: [] })
  api.listMcpConnections.mockResolvedValue([])
  api.listAgentKeys.mockResolvedValue([])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

async function render(search = '', context: typeof hosted | null = hosted) {
  history.replaceState(null, '', '/connections' + search)
  await act(async () =>
    root.render(
      <Hosted.Provider value={context}>
        <ConnectionsDashboard />
      </Hosted.Provider>,
    ),
  )
}

async function click(label: string, scope: ParentNode = document.body) {
  const button = Array.from(scope.querySelectorAll('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
  if (!button) throw Error(`Missing button ${label}`)
  await act(async () => button.click())
}

it('keeps copying config separate from authorization and checks real use after setup', async () => {
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await render()
  await click('Connect Codex')
  await click('Copy')
  expect(copy).toHaveBeenCalledWith(hosted.config.mcp)
  expect(document.querySelector('[role="dialog"] button[aria-label="Copied"]')).not.toBeNull()
  expect(document.body.textContent).toContain('Use Tondo to list my canvases without changing anything.')
  expect(container.textContent).toContain('None connected')
  api.listMcpConnections.mockResolvedValue([client])
  await click('Check access')
  expect(container.textContent).toContain('Organization · Alpha')
  expect(container.textContent).toContain('No use recorded')
  expect(container.textContent).toContain('offline_access')
  api.listMcpConnections.mockResolvedValue([{ ...client, lastUsedAt: Date.now() }])
  await click('Refresh')
  expect(container.textContent).toContain('last used just now')
})

it('requires confirmation naming both organizations before reconnecting only the selected client', async () => {
  api.listMcpConnections.mockResolvedValue([client, { ...client, clientId: 'other', name: 'Cursor' }])
  await render()
  await click('Reconnect Codex')
  const dialog = () => document.querySelector('[role="alertdialog"]')!
  expect(dialog().textContent).toContain('Alpha')
  expect(dialog().textContent).toContain('Bravo')
  await click('Cancel', dialog())
  expect(api.disconnectMcpClient).not.toHaveBeenCalled()
  await click('Reconnect Codex')
  await click('Disconnect and set up again', dialog())
  expect(api.disconnectMcpClient).toHaveBeenCalledExactlyOnceWith('original')
  expect(container.textContent).toContain('Cursor')
  expect(document.body.textContent).toContain('Add Tondo to Codex')
})

it('uses the self-hosted origin and leaves provider and key settings independent', async () => {
  await render('?section=orbit', null)
  expect(container.textContent).toContain('Provider settings')
  expect(api.listMcpConnections).not.toHaveBeenCalled()
  await render('?section=invalid', null)
  await click('Connect Codex')
  expect(document.body.textContent).toContain(`${location.origin}/mcp`)
  expect(document.body.textContent).not.toContain('Selected organization')
  await click('Skip for now', document.querySelector('[role="dialog"]')!)
  await click('Other MCP clients')
  expect(container.textContent).toContain('Client picker')
  expect(api.listAgentKeys).not.toHaveBeenCalled()
})

it('mints keys explicitly for the selected organization and lists the actual binding on each key', async () => {
  const key = {
    id: 'first',
    name: 'CI',
    start: 'dpk_abc',
    createdAt: 1,
    lastUsedAt: null,
    organization: client.organization,
  }
  api.listAgentKeys.mockResolvedValue([key])
  api.createAgentKey.mockResolvedValue({ ...key, id: 'second', secret: 'new-key', organization: hosted.org })
  await render('?section=keys')
  expect(container.textContent).toContain('Organization · Alpha')
  await click('Create key')
  expect(api.createAgentKey).toHaveBeenCalledExactlyOnceWith('', 'b')
  expect(container.textContent).toContain('Organization · Bravo')
  expect(container.textContent).toContain(hosted.config.mcp)
  expect(api.listMcpConnections).not.toHaveBeenCalled()
})

it('distinguishes unbound hosted clients and a failed disconnect from a revoked grant', async () => {
  api.listMcpConnections.mockResolvedValue([{ ...client, organization: null, scopes: [] }])
  api.disconnectMcpClient.mockRejectedValueOnce(Error('offline'))
  await render()
  expect(container.textContent).toContain('Reconnect to grant access')
  expect(container.querySelector('[data-slot="card-row"] [data-slot="badge"]')).toBeNull()
  await click('Disconnect Codex')
  await click('Disconnect', document.querySelector('[role="alertdialog"]')!)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('could not be disconnected')
  expect(container.textContent).toContain('Reconnect to grant access')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('offers a retry instead of an empty state when either list is unavailable', async () => {
  api.listMcpConnections.mockRejectedValueOnce(Error('offline'))
  api.listAgentKeys.mockRejectedValueOnce(Error('offline'))
  await render()
  expect(container.textContent).not.toContain('None connected')
  await click('Refresh')
  expect(container.textContent).toContain('None connected')
  await render('?section=keys')
  expect(container.textContent).not.toContain('No keys yet')
  await click('Try again')
  expect(container.textContent).toContain('No keys yet')
})

it('manages account limits and revocation before the first workspace is created', async () => {
  const overview = {
    admin: true,
    workers: [
      {
        id: 'linux',
        status: {
          slots: 2,
          cpus: 1,
          memoryMB: 2048,
          storageMB: 256,
          retentionDays: 30,
          perUser: 1,
          perUserWorkspaces: 20,
          runtime: 'runsc',
          image: 'test',
          capacity: { cpus: 4, freeMemory: 1048576, freeDisk: 1073741824, maxWorkspaces: 50 },
          assignedUsers: ['alice'],
          blockedUsers: [],
          draining: false,
          history: [],
          environments: [],
        },
      },
    ],
  }
  api.req.mockResolvedValue(overview)
  await render('?section=orbit')
  expect(container.textContent).not.toContain('Account limits')
  await click('Manage all')
  expect(api.req).toHaveBeenCalledWith('/api/orbit/environments?all=1', expect.anything())
  expect(container.textContent).toContain('Account limits')
  expect(container.querySelector('a[href="/api/orbit/diagnostics"]')).toBeTruthy()
  await click('Pause new workspaces')
  expect(api.req).toHaveBeenCalledWith('/api/orbit/environments/linux/drain', {
    method: 'PUT',
    body: JSON.stringify({ draining: true }),
  })
  const runs = container.querySelector<HTMLInputElement>('input[name=runs]')!
  expect(runs.max).toBe('2')
  runs.value = '2'
  await click('Save', runs.form!)
  expect(api.req).toHaveBeenCalledWith('/api/orbit/environments/linux/alice/quota', {
    method: 'PUT',
    body: JSON.stringify({ quota: { concurrency: 2, workspaces: 20 } }),
  })
  await click('Disable user')
  await click('Disable user', document.querySelector('[role="alertdialog"]')!)
  expect(api.req).toHaveBeenCalledWith('/api/orbit/environments/linux/alice', {
    method: 'POST',
    body: JSON.stringify({ action: 'block', all: true }),
  })
})
