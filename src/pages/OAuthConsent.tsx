import type { ConnectionOrganization } from '../../shared/agentConnections'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { useTondo } from '../lib/tondo'
import { useEffect, useState } from 'react'
import { AuthPanel, AuthViewport } from '../components/auth/AuthLayout'
import { AuthCardText } from '../components/ui/screen'
import { Button } from '../components/ui/button'
import { Callout } from '../components/ui/callout'
import { useT, type PlainMessageKey } from '../lib/i18n'

type ConsentClient = { name: string; organizations?: ConnectionOrganization[] }

/** A failure we describe ourselves (`key`), or one the browser described (`text`). */
type Failure = { key: PlainMessageKey } | { text: string }

/** Thrown for a failure whose words are ours, so the message is picked in the
 *  active language when it is shown rather than when it happens. */
class ConsentError extends Error {
  readonly key: PlainMessageKey

  constructor(key: PlainMessageKey) {
    super(key)
    this.key = key
  }
}

function failureOf(err: unknown, fallback: PlainMessageKey): Failure {
  if (err instanceof ConsentError) return { key: err.key }
  if (err instanceof Error) return { text: err.message }
  return { key: fallback }
}

export function OAuthConsent({ email }: { email: string }) {
  const t = useT()
  /* the authorize request, signed by the server, which opened this page with it as its
     query; the server reads the client from it and records the answer against it */
  const hosted = useTondo()
  const oauthQuery = location.search.replace(/^\?/, '')
  const [client, setClient] = useState<ConsentClient | null>(null)
  const [chosenId, setChosenId] = useState<string>()
  const organizations = client?.organizations
  // Only an explicit choice on this screen may override the current organization.
  const organization =
    organizations?.find((org) => org.id === (chosenId ?? hosted?.org.id)) ?? (organizations ? undefined : hosted?.org)
  const [error, setError] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/mcp-consent?oauth_query=${encodeURIComponent(oauthQuery)}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new ConsentError('auth.consentExpired')
        return res.json() as Promise<ConsentClient>
      })
      .then(setClient)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(failureOf(err, 'auth.consentLoadFailed'))
      })
    return () => controller.abort()
  }, [oauthQuery])

  async function respond(accept: boolean) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/mcp-consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept, oauth_query: oauthQuery, workspaceId: organization?.id }),
      })
      if (hosted && res.status === 409) throw new ConsentError('auth.consentConflict')
      if (!res.ok) throw new ConsentError('auth.consentFinishFailedRetry')
      const result = (await res.json()) as { redirectURI: string }
      location.assign(result.redirectURI)
    } catch (err) {
      setError(failureOf(err, 'auth.consentFinishFailed'))
      setBusy(false)
    }
  }

  return (
    <AuthViewport>
      <AuthPanel
        className="max-w-[464px]"
        title={client ? t('auth.consentTitle', { name: client.name }) : t('auth.consentTitleGeneric')}
      >
        <AuthCardText className="-mt-2 text-body">{t('auth.consentSignedInAs', { email })}</AuthCardText>
        {!client && !error && <AuthCardText role="status">{t('common.loading')}</AuthCardText>}
        {hosted && organizations && (organizations.length > 1 || !organization) && (
          <Select
            value={organization?.id ?? ''}
            disabled={busy}
            onValueChange={(id) => {
              setChosenId(id)
              setError(null)
            }}
          >
            <SelectTrigger aria-label={t('connections.chooseOrg')} className="h-11 w-full">
              <SelectValue placeholder={t('connections.chooseOrg')} />
            </SelectTrigger>
            <SelectContent>
              {organizations.map((org) => (
                <SelectItem key={org.id} value={org.id}>
                  {org.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {organization ? (
          <AuthCardText className="rounded-card bg-sub p-4 text-ink" aria-live="polite">
            {t('auth.consentOrganization', { name: organization.name })}
          </AuthCardText>
        ) : !hosted ? (
          <AuthCardText className="rounded-card bg-sub p-4 text-ink">{t('auth.consentScope')}</AuthCardText>
        ) : null}
        {error && (
          <Callout tone="error" role="alert">
            {'key' in error ? t(error.key) : error.text}
          </Callout>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Button size="lg" disabled={!client || busy} onClick={() => void respond(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="lg"
            aria-busy={busy}
            disabled={!client || busy || (!!hosted && !organization)}
            onClick={() => void respond(true)}
          >
            {busy ? t('auth.connecting') : t('auth.connect')}
          </Button>
        </div>
      </AuthPanel>
    </AuthViewport>
  )
}
