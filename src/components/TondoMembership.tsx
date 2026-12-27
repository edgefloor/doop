import { Button } from './ui/button'
import { Input } from './ui/input'
import { Hosted, type Config, type Organization } from '../lib/tondo'
import { useMemo, useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Copy, ExternalLink } from 'lucide-react'
import { authorizeResumePath } from '../../shared/signInPath'
import { authClient } from '../lib/auth'
import { safeRelativeTarget } from '../lib/safeTarget'
import { Dough } from './Logo'
import './tondoMembership.css'

type Membership = {
  selected?: Organization
  orgs: Organization[]
  unavailable: boolean
  subject: string
  invitations: { id: string; name: string; workspaceId: string }[]
  seats?: { id: string; name: string; role: string; active: boolean }[]
  pending?: { id: string; subject: string }[]
  projects: { id: string; name: string; shared: string | null }[]
}
const endpoint = '/api/tondo/membership'

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <div className="td-copy">
      <code>{value}</code>
      <Button
        aria-label="Copy"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          } catch {
            setFailed(true)
          }
        }}
      >
        {copied ? <Check size={16} /> : failed ? 'Select text' : <Copy size={16} />}
      </Button>
    </div>
  )
}

function Setup({ mcp }: { mcp: string }) {
  return (
    <section>
      <h2>Connect Codex</h2>
      <p>
        Every lesson uses Codex with an OpenAI model. Choose the model and settings shown in the lesson for similar
        results. You can also use any compatible MCP client or design by hand.
      </p>
      <p>
        Sign in to Codex with your own account. Add a remote MCP server named <strong>tondo</strong> with this URL.
      </p>
      <CopyValue value={mcp} />
      <p>
        Approve access to this organization, then ask Codex to list your Tondo canvases. You can disconnect clients in
        Settings.
      </p>
      <details>
        <summary>Set up with the Codex CLI</summary>
        <CopyValue value={`codex mcp add tondo --url "${mcp}"`} />
        <CopyValue value="codex mcp login tondo" />
      </details>
      <p>
        Orbit is Tondo’s built-in assistant. Configure its provider separately in Settings. Your Whop membership covers
        Tondo access. Your AI provider handles model usage.
      </p>
    </section>
  )
}

function returnPath() {
  const q = new URLSearchParams(location.search)
  if (location.pathname === '/auth') {
    if (q.has('client_id') && q.has('response_type')) return authorizeResumePath(location.search)
    return safeRelativeTarget(q.get('redirect_to') || q.get('redirect_uri')) || '/'
  }
  return location.pathname + location.search
}

function MemberApp({ config, children }: { config: Config; children: ReactNode }) {
  const { data: session, isPending } = authClient.useSession()
  if (isPending && !session) return null
  return (
    <MemberView key={session?.user.id ?? 'visitor'} user={session?.user.id} config={config}>
      {children}
    </MemberView>
  )
}
function MemberView({ config, user, children }: { config: Config; user?: string; children: ReactNode }) {
  const [state, setState] = useState<Membership>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const org = state?.selected
  const onboardingKey = 'tondo.welcome.' + user + '.' + org?.id
  const [opened, setOpened] = useState('')
  const ready = useMemo(() => {
    if (opened === onboardingKey) return true
    try {
      return localStorage.getItem(onboardingKey) === 'done'
    } catch {
      return false
    }
  }, [opened, onboardingKey])
  const [name, setName] = useState('')
  const atCenter = location.pathname === '/organization'
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    if (!user) return
    let live = true
    const load = async () => {
      try {
        const r = await fetch(endpoint, { cache: 'no-store' })
        if (!live) return
        if (r.status === 401) {
          location.reload()
          return
        }
        if (!r.ok) throw Error('We couldn’t verify your membership. Please try again or switch accounts.')
        const next = (await r.json()) as Membership
        if (live) {
          setState(next)
          setError('')
        }
      } catch (e) {
        if (live) {
          setState(undefined)
          setError(e instanceof Error ? e.message : 'Check your connection.')
        }
      }
    }
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [user, epoch])
  async function perform(op: string, target = '', workspaceId = org?.id ?? '') {
    setBusy(true)
    setError('')
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
        body: JSON.stringify({ op, target, workspaceId }),
      })
      const data = await r.json()
      if (!r.ok) throw Error(data.error || 'Try again.')
      if (op === 'select' || op === 'accept') {
        location.assign('/')
        return
      }
      setState(data)
      setTarget('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }
  async function signIn() {
    setBusy(true)
    try {
      const res = await authClient.signIn.social({
        provider: 'whop',
        callbackURL: returnPath(),
        errorCallbackURL: '/auth?error=whop',
      })
      if (res.error) throw Error()
    } catch {
      setError('Whop sign-in could not start. Please try again.')
      setBusy(false)
    }
  }
  const signOut = async () => {
    await authClient.signOut()
    location.assign('/')
  }
  const alerts = state?.invitations.length && !dismissed
  const skip = location.pathname === '/oauth/consent' || location.pathname === '/auth'
  if (user && !state && !error)
    return (
      <div className="td-shell" role="status">
        Checking membership…
      </div>
    )
  if (user && org && state && !atCenter && !alerts && (ready || skip)) {
    return (
      <Hosted.Provider value={{ config, org }}>
        <div key={org.id} style={{ display: 'contents' }}>
          {children}
        </div>
      </Hosted.Provider>
    )
  }
  return (
    <div className="td-shell">
      <main className="td-members">
        <header>
          <Dough className="w-[110px]" />
          {user && <Button onClick={signOut}>Switch account</Button>}
        </header>
        {!user ? (
          <>
            <h1>Welcome to Tondo</h1>
            <p>Sign in with the Whop account you used to join the community or accept a team invitation.</p>
            <Button className="primary" disabled={busy} onClick={signIn}>
              Continue with Whop <ArrowRight size={17} />
            </Button>
            <a href={config.join}>
              Join the community <ExternalLink size={14} />
            </a>
            {location.search.includes('error=') && (
              <p role="alert">Sign-in didn’t finish. Check that your Whop email is verified and try again.</p>
            )}
          </>
        ) : !state ? (
          <Button onClick={() => setEpoch((x) => x + 1)}>Try again</Button>
        ) : (
          <>
            {!!alerts && (
              <section>
                <h2>Team invitations</h2>
                {state.invitations.map((inv) => (
                  <div key={inv.id} className="td-row">
                    <span>{inv.name}</span>
                    <Button disabled={busy} onClick={() => perform('accept', inv.id, inv.workspaceId)}>
                      Accept seat
                    </Button>
                  </div>
                ))}
                <p>Your team pays for your seat. You can use this organization without a separate purchase.</p>
                {org && <Button onClick={() => setDismissed(true)}>Decide later</Button>}
              </section>
            )}
            {!org && !alerts && (
              <>
                <h1>{state.unavailable ? 'Whop is unavailable' : 'Membership required'}</h1>
                <p>
                  {state.unavailable
                    ? 'We couldn’t check your access. Please try again shortly.'
                    : 'Join or renew your membership, then check again. If a team is inviting you, send the owner your Whop ID.'}
                </p>
                {!state.unavailable && (
                  <>
                    <CopyValue value={state.subject} />
                    <a className="primary" href={config.join}>
                      Join or renew <ArrowRight size={16} />
                    </a>
                  </>
                )}
                <Button disabled={busy} onClick={() => perform('refresh')}>
                  Check again
                </Button>
              </>
            )}
            {org && (!alerts || atCenter) && (
              <>
                <h1>{org.name}</h1>
                {atCenter ? (
                  <a href="/">← All canvases</a>
                ) : (
                  <p>Your organization is ready. New canvases are private until you choose to share them.</p>
                )}
                {atCenter && (
                  <>
                    {org.role === 'owner' && (
                      <form
                        className="td-row"
                        onSubmit={async (e) => {
                          e.preventDefault()
                          setBusy(true)
                          try {
                            const response = await fetch('/api/workspaces/' + org.id, {
                              method: 'PATCH',
                              headers: { 'content-type': 'application/json' },
                              body: JSON.stringify({ name: name.trim() }),
                            })
                            if (!response.ok) throw Error()
                            setName('')
                            setEpoch((x) => x + 1)
                          } catch {
                            setError('Couldn’t rename this organization.')
                          } finally {
                            setBusy(false)
                          }
                        }}
                      >
                        <Input
                          aria-label="Organization name"
                          maxLength={80}
                          placeholder={org.name}
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                        <Button type="submit" disabled={busy || !name.trim()}>
                          Rename
                        </Button>
                      </form>
                    )}
                    {state.orgs.length > 1 && (
                      <section>
                        <h2>Organizations</h2>
                        {state.orgs.map((o) => (
                          <div className="td-row" key={o.id}>
                            {o.name}
                            {org.id === o.id ? (
                              <Check size={16} />
                            ) : (
                              <Button onClick={() => perform('select', '', o.id)}>Switch</Button>
                            )}
                          </div>
                        ))}
                      </section>
                    )}
                    <section>
                      <h2>{org.role === 'owner' ? 'Members' : 'Team seat'}</h2>
                      {org.role === 'owner' ? (
                        <>
                          <p>
                            {state.seats?.filter((m) => m.active).length} of {org.capacity} seats used ·{' '}
                            {state.pending?.length} reserved
                          </p>
                          {state.seats?.map((m) => (
                            <div className="td-row" key={m.id}>
                              <span>
                                {m.name} · {m.active ? m.role : 'Suspended'}
                              </span>
                              {m.role !== 'owner' && (
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    if (confirm('Remove ' + m.name + ' from this organization?'))
                                      void perform('remove', m.id)
                                  }}
                                >
                                  Remove
                                </Button>
                              )}
                            </div>
                          ))}
                          {state.pending?.map((p) => (
                            <div className="td-row" key={p.id}>
                              <span>{p.subject} · Invited</span>
                              <Button disabled={busy} onClick={() => perform('cancel', p.id)}>
                                Cancel
                              </Button>
                            </div>
                          ))}
                          {(state.seats?.length ?? 0) + (state.pending?.length ?? 0) < org.capacity && (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                void perform('invite', target.trim())
                              }}
                            >
                              <p>
                                Reserve a seat for seven days. Ask your teammate to sign in to Tondo with this Whop ID
                                to accept.
                              </p>
                              <div className="td-row">
                                <Input
                                  required
                                  value={target}
                                  onChange={(e) => setTarget(e.target.value)}
                                  aria-label="Teammate Whop ID"
                                  placeholder="user_…"
                                />
                                <Button type="submit" disabled={busy}>
                                  Invite
                                </Button>
                              </div>
                            </form>
                          )}
                          <a href={config.manage}>
                            Manage on Whop <ExternalLink size={14} />
                          </a>
                          <Button disabled={busy} onClick={() => perform('refresh')}>
                            Check again
                          </Button>
                        </>
                      ) : (
                        <p>Your organization owner pays for your seat.</p>
                      )}
                      <p>Your Whop ID</p>
                      <CopyValue value={state.subject} />
                    </section>
                    {!!state.projects.length && (
                      <section>
                        <h2>Your canvases</h2>
                        <p>
                          Sharing allows other active members of this organization to edit a canvas, subject to folder
                          permissions.
                        </p>
                        {state.projects.map((p) => (
                          <div className="td-row" key={p.id}>
                            <span>{p.name}</span>
                            <Button disabled={busy} onClick={() => perform(p.shared ? 'unshare' : 'share', p.id)}>
                              {p.shared ? 'Make private' : 'Share with organization'}
                            </Button>
                          </div>
                        ))}
                      </section>
                    )}
                  </>
                )}
                <Setup mcp={config.mcp} />
                {!atCenter && (
                  <Button
                    className="primary"
                    onClick={() => {
                      try {
                        localStorage.setItem(onboardingKey, 'done')
                      } catch {
                        /* this tab only */
                      }
                      setOpened(onboardingKey)
                    }}
                  >
                    Open Tondo <ArrowRight size={16} />
                  </Button>
                )}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <a href={config.source}>Source code</a>
          <a href={config.support}>Get help</a>
        </footer>
      </main>
    </div>
  )
}

export function TondoBoundary({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/tondo', { signal: controller.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error()
        setConfig(await r.json())
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [])
  if (error)
    return (
      <div className="td-shell">
        <Button onClick={() => location.reload()}>Couldn’t reach Tondo. Retry</Button>
      </div>
    )
  if (!config) return null
  return config.hosted ? <MemberApp config={config}>{children}</MemberApp> : children
}
