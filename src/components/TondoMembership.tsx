import { isLearnPath } from '../../shared/learn'
import { useT } from '../lib/i18n'
import { WorkspaceSetup } from './WorkspaceSetup'
import { Toast, ToastAction } from './ui/toast'
import { Button } from './ui/button'
import { CodeBlock } from './ui/code-block'
import { OrganizationCenter, type Membership } from './OrganizationCenter'
import { Hosted, type Config } from '../lib/tondo'
import { useMemo, useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, X } from 'lucide-react'
import { AuthPage } from '../pages/AuthPage'
import { authClient } from '../lib/auth'
import { connectIdentity } from '../lib/loginMethods'
import { Dough } from './Logo'
import './tondoMembership.css'

const endpoint = '/api/tondo/membership'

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
  const t = useT()
  const [state, setState] = useState<Membership>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState('')
  const [refreshFailed, setRefreshFailed] = useState(false)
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
  const consent = location.pathname === '/oauth/consent'
  const atCenter =
    location.pathname === '/organization' ||
    (location.pathname === '/auth' && new URLSearchParams(location.search).has('invite'))
  const invite = atCenter ? new URLSearchParams(location.search).get('invite') : null
  const membershipUrl = invite
    ? endpoint + '?invite=' + encodeURIComponent(invite)
    : atCenter
      ? endpoint
      : endpoint + '?summary=1'
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    if (!user || busy) return
    let live = true
    let timer: number
    const load = async () => {
      try {
        const r = await fetch(membershipUrl, { cache: 'no-store' })
        if (!live) return
        if (r.status === 401) {
          location.reload()
          return
        }
        if (r.status === 403) setState(undefined)
        if (!r.ok) throw Error(r.statusText)
        const next = (await r.json()) as Membership
        if (live) {
          setState(next)
          setRefreshFailed(false)
        }
      } catch {
        // Keep the mounted editor on network errors. A confirmed denial or
        // an authoritative response without an organization still gates it.
        if (live) setRefreshFailed(true)
      } finally {
        if (live) timer = window.setTimeout(load, 60_000)
      }
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [user, epoch, busy, membershipUrl])
  async function perform(op: string, target = '', workspaceId = org?.id ?? '') {
    setBusy(true)
    setError('')
    try {
      const r = await fetch(membershipUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
        body: JSON.stringify({ op, target, workspaceId }),
      })
      const data = await r.json().catch(() => null)
      if (!r.ok || !data) throw Error(data?.error || t('common.retry'))
      // A sponsored member can arrive here straight from an MCP client.
      // Keep the signed consent query intact and mount consent in place.
      if ((op === 'select' || op === 'accept' || op === 'leave') && !consent) {
        const destination = op === 'select' ? '/organization' : '/'
        location.assign(
          op === 'accept' && isLearnPath(location.pathname) ? location.pathname + location.search : destination,
        )
        return true
      }
      setState(data)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.retry'))
      return false
    } finally {
      setBusy(false)
    }
  }
  async function connectWhop() {
    setBusy(true)
    try {
      await connectIdentity('whop', location.pathname + location.search)
    } catch {
      setError(t('teams.connectError'))
      setBusy(false)
    }
  }
  const signOut = async () => {
    await authClient.signOut()
    location.assign(invite ? '/organization?invite=' + encodeURIComponent(invite) : '/')
  }
  const invitationKey =
    state?.invitations
      .map((invite) => invite.id)
      .sort()
      .join(',') ?? ''
  const alerts = !!invitationKey && (!org || dismissed !== invitationKey)
  const invalidInvite = !!invite && !!state && !state.invitations.some((i) => i.id === invite)
  const skip = consent || location.pathname === '/auth'
  if (user && !state && !refreshFailed && !error)
    return (
      <div className="td-shell" role="status">
        {t('teams.checking')}
      </div>
    )
  if (user && org && state && !atCenter && !invite && (ready || skip)) {
    return (
      <Hosted.Provider value={{ config, org }}>
        <div key={org.id} style={{ display: 'contents' }}>
          {children}
        </div>
        {!skip &&
          (refreshFailed ? (
            <Toast>
              {t('connect.retryAccess')}
              <ToastAction onClick={() => setEpoch((x) => x + 1)}>{t('common.retry')}</ToastAction>
            </Toast>
          ) : alerts && state.invitations[0] ? (
            <Toast className="flex-wrap">
              <span className="min-w-0 flex-1">{t('connect.invitation', { name: state.invitations[0].name })}</span>
              <a href="/organization#invitations" className="shrink-0 underline">
                {t('connect.viewInvites')}
              </a>
              <ToastAction aria-label={t('common.close')} onClick={() => setDismissed(invitationKey)}>
                <X size={14} />
              </ToastAction>
            </Toast>
          ) : null)}
      </Hosted.Provider>
    )
  }
  return (
    <div className="td-shell">
      <main className="td-members" data-center={atCenter && !!org}>
        <header>
          <Dough className="w-[110px]" />
          {user && <Button onClick={signOut}>{t('teams.switchAccount')}</Button>}
        </header>
        {!user ? (
          <>
            {invite && <p>{t('teams.inviteSignIn')}</p>}
            <AuthPage inSheet hosted />
            {!invite && (
              <a href={config.join}>
                {t('teams.joinCommunity')} <ExternalLink size={14} />
              </a>
            )}
          </>
        ) : state?.needsWhop ? (
          <>
            <h1>{t('teams.connectWhop')}</h1>
            <p>{t('teams.linkWhop')}</p>
            <Button variant="primary" block size="lg" className="primary" disabled={busy} onClick={connectWhop}>
              {t('teams.connectWhop')} <ArrowRight size={17} />
            </Button>
            {new URLSearchParams(location.search).has('error') && <p role="alert">{t('teams.connectError')}</p>}
          </>
        ) : !state ? (
          <Button onClick={() => setEpoch((x) => x + 1)}>{t('common.retry')}</Button>
        ) : (
          <>
            {invalidInvite && <p role="alert">{t('teams.invalid')}</p>}
            {!!alerts && (
              <section id="invitations">
                <h2>{t('teams.invitations')}</h2>
                <p>{t('teams.sponsored')}</p>
                {state.invitations.map((inv) => (
                  <div key={inv.id} className="td-row">
                    <span>{inv.name}</span>
                    <Button disabled={busy} onClick={() => perform('accept', inv.id, inv.workspaceId)}>
                      {t('teams.accept')}
                    </Button>
                  </div>
                ))}

                {org && <Button onClick={() => setDismissed(invitationKey)}>{t('teams.later')}</Button>}
              </section>
            )}
            {!org && !alerts && invalidInvite && <a href="/">{t('common.back')}</a>}
            {!org && !alerts && !invalidInvite && (
              <>
                <h1>{state.unavailable ? t('teams.outage') : t('teams.required')}</h1>
                <p>{state.unavailable ? t('teams.outageHelp') : t('teams.requiredHelp')}</p>
                {!state.unavailable && (
                  <>
                    <CodeBlock text={state.subject} />
                    <Button asChild variant="primary" block size="lg" className="primary">
                      <a href={config.join}>
                        {t('teams.renew')} <ArrowRight size={16} />
                      </a>
                    </Button>
                  </>
                )}
                <Button disabled={busy} onClick={() => perform('refresh')}>
                  {t('teams.check')}
                </Button>
              </>
            )}
            {org && (!alerts || atCenter) && (
              <>
                {atCenter && (
                  <a className="mb-3 text-ink-soft" href="/">
                    <ArrowLeft size={14} />
                    {t('home.allCanvases')}
                  </a>
                )}
                {atCenter ? (
                  <OrganizationCenter
                    key={org.id}
                    state={state}
                    org={org}
                    userId={user}
                    config={config}
                    busy={busy}
                    perform={perform}
                  />
                ) : (
                  <>
                    <h1>{org.name}</h1>
                    <p>{t('teams.ready')}</p>
                    <WorkspaceSetup key={onboardingKey} storageKey={onboardingKey + '.workflow'} mcp={config.mcp} />
                  </>
                )}
                {!atCenter && (
                  <Button
                    variant="primary"
                    block
                    size="lg"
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
                    {t('connect.openTondo')} <ArrowRight size={16} />
                  </Button>
                )}
              </>
            )}
          </>
        )}
        {refreshFailed && <p role="alert">{t('connect.retryAccess')}</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <a href={config.source}>{t('teams.source')}</a>
          <a href={config.support}>{t('teams.help')}</a>
        </footer>
      </main>
    </div>
  )
}

export function TondoBoundary({ children }: { children: ReactNode }) {
  const t = useT()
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
        <Button onClick={() => location.reload()}>{t('teams.retry')}</Button>
      </div>
    )
  if (!config) return null
  return config.hosted ? <MemberApp config={config}>{children}</MemberApp> : children
}
