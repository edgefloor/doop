// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ShareModal } from '../src/components/ShareModal'
import { Hosted } from '../src/lib/tondo'

const session = vi.hoisted(() => ({ id: 'mia' }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: session } }) } }))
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

it('discards manager controls and late responses when the account changes on the same canvas', async () => {
  const canvas = { id: 'c', name: 'Winter', workspaceId: 'w', ownerId: 'mia' }
  const member = { userId: 'm', name: 'Mateo', email: 'm@example.test', owner: false, role: 'view' }
  const manager = () =>
    Response.json({
      linkAccess: 'none',
      canManage: true,
      members: [{ ...member, inherited: { source: 'workspace', role: 'edit' } }],
    })
  let finishManagerRead!: (value: Response) => void
  const delayed = new Promise<Response>((resolve) => {
    finishManagerRead = resolve
  })
  const reads = vi
    .fn()
    .mockResolvedValueOnce(manager())
    .mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(Response.json({ linkAccess: 'view', canManage: false, members: [member] }))
  vi.stubGlobal('fetch', (url: string) =>
    url === '/api/canvases/c/members?access=1' ? reads(url) : Promise.resolve(Response.json({ workspaces: [] })),
  )
  const root = createRoot(document.createElement('div'))
  const render = async (id: string) => {
    session.id = id
    await act(async () =>
      root.render(<ShareModal canvas={canvas} onChange={() => {}} onClose={() => {}} onCopied={() => {}} />),
    )
  }
  const dialog = () => document.querySelector('[data-slot=modal]')!
  const invite = () => dialog().querySelector('input[type=email]')
  try {
    await render('mia')
    expect(dialog().textContent).toContain('via workspace')
    expect(invite()).not.toBeNull()
    await render('another-manager')
    expect(dialog().textContent).not.toContain('Mateo')
    expect(invite()).toBeNull()
    await render('ordinary')
    expect(dialog().textContent).toContain('Mateo')
    await act(async () => finishManagerRead(manager()))
    expect(dialog().textContent).not.toContain('via workspace')
    expect(dialog().querySelector('button[aria-label^="What Mateo"]')).toBeNull()
    expect(invite()).toBeNull()
    expect(reads).toHaveBeenCalledTimes(3)
  } finally {
    session.id = 'mia'
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})

it.each(['Home', 'editor'])(
  'ignores a late Community listing result after leaving the original %s session',
  async (source) => {
    const canvas = { id: 'c', name: 'Winter', ownerId: 'mia' }
    const onChange = vi.fn()
    let finish!: (value: Response) => void
    const listing = new Promise<Response>((resolve) => {
      finish = resolve
    })
    const publish = vi.fn(() => listing)
    vi.stubGlobal('fetch', (url: string) => {
      if (url === '/api/canvases/c/publish') return publish()
      if (url === '/api/workspaces') return Promise.resolve(Response.json({ workspaces: [] }))
      return Promise.resolve(Response.json({ members: [], canManage: session.id === 'mia', linkAccess: 'none' }))
    })
    const root = createRoot(document.createElement('div'))
    const render = async () => {
      const account = session.id
      await act(async () =>
        root.render(
          <ShareModal
            canvas={canvas}
            onChange={onChange}
            onClose={() => {}}
            onCopied={() => {}}
            isCurrentVisit={source === 'editor' ? () => session.id === account : undefined}
          />,
        ),
      )
    }
    try {
      await render()
      await act(async () => document.querySelector<HTMLInputElement>('[data-slot=modal] input[type=checkbox]')!.click())
      expect(publish).toHaveBeenCalledOnce()
      if (source === 'editor') await act(async () => root.render(null))
      session.id = 'ordinary'
      await render()
      await act(async () => finish(Response.json({ publishedAt: 123, category: 'website', description: '' })))
      expect(onChange).not.toHaveBeenCalled()
    } finally {
      session.id = 'mia'
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  },
)
