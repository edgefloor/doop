// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { Hosted } from '../src/lib/tondo'
import { OAuthConsent } from '../src/pages/OAuthConsent'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

it('approves the organization chosen on consent without switching the browser or retrying a conflicting grant', async () => {
  const org = { id: 'one', name: 'First studio', role: 'member', capacity: 3 }
  const config = { hosted: true, mcp: '/mcp', source: '', join: '', manage: '', support: '' }
  const organizations = [
    { id: org.id, name: org.name },
    { id: 'two', name: 'Second studio' },
  ]
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ name: 'Codex', organizations }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  history.replaceState(null, '', '/oauth/consent?client_id=client&sig=signature')
  try {
    await act(async () =>
      root.render(
        <Hosted.Provider value={{ config, org }}>
          <OAuthConsent email="member@example.com" />
        </Hosted.Provider>,
      ),
    )
    const chooser = host.querySelector<HTMLElement>('[role="combobox"]')!
    expect(chooser.textContent).toContain(org.name)
    await act(async () => chooser.click())
    const options = document.querySelectorAll<HTMLElement>('[role="option"]')
    await act(async () => options[1]!.click())
    expect(chooser.textContent).toContain('Second studio')
    const approve = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Connect')!
    await act(async () => approve.click())
    expect(host.textContent).toContain('disconnect any previous authorization')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/mcp-consent',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ accept: true, oauth_query: 'client_id=client&sig=signature', workspaceId: 'two' }),
      }),
    )
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
