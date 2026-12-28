// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ShareModal } from '../src/components/ShareModal'
import { Hosted } from '../src/lib/tondo'

vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: { id: 'mia' } } }) } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('retries hosted membership without exposing a share action before the owner knows the current state', async () => {
  const org = { id: 'w', name: 'Northwind', role: 'member', capacity: 3 }
  const config = { hosted: true, mcp: '/mcp', source: '/source', join: '', manage: '', support: '' }
  const canvas = { id: 'c', name: 'Winter', workspaceId: 'w', ownerId: 'mia' }
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ projects: [{ id: 'c', shared: false }] }))
    .mockResolvedValueOnce(Response.json({ projects: [{ id: 'c', shared: true }] }))
  vi.stubGlobal('fetch', fetch)
  const root = createRoot(document.createElement('div'))
  const action = () => document.querySelector<HTMLButtonElement>('[data-slot=modal] [data-slot=button]')!
  try {
    await act(async () =>
      root.render(
        <Hosted.Provider value={{ org, config }}>
          <ShareModal canvas={canvas} onChange={() => {}} onClose={() => {}} onCopied={() => {}} />
        </Hosted.Provider>,
      ),
    )
    expect(action().textContent).toBe('Try again')
    expect(document.querySelector('[data-slot=modal] input')).toBeNull()
    await act(async () => action().click())
    expect(action().textContent).toBe('Share with organization')
    await act(async () => action().click())
    expect(action().textContent).toBe('Make private')
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/tondo/membership',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ op: 'share', target: 'c', workspaceId: 'w' }),
      }),
    )
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
