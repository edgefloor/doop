import { useEffect, useState } from 'react'
import { api, errorMessage, type McpConnectionInfo } from '../lib/api'
import { posthog } from '../lib/posthog'
import { timeAgo } from '../lib/time'
import { t as translate, useT } from '../lib/i18n'
import { useTondo } from '../lib/tondo'
import { ConfirmDialog } from './ui/alert-dialog'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Note } from './ui/note'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { SyncIcon, UnplugIcon } from './ui/icons'

type ClientAction = { connection: McpConnectionInfo; reconnect: boolean }

export function ConnectedAgents({ onReconnect }: { onReconnect: (client: McpConnectionInfo) => void }) {
  const t = useT()
  const hosted = useTondo()
  const [connections, setConnections] = useState<McpConnectionInfo[] | null>(null)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<ClientAction | null>(null)
  const [busy, setBusy] = useState(false)

  // Returning from browser consent is a reason to check the server, never proof of approval.
  function refresh() {
    setError('')
    setConnections(null)
  }

  useEffect(() => {
    if (connections || error) return
    let current = true
    api.listMcpConnections().then(
      (rows) => {
        if (current) setConnections(rows)
      },
      (e: unknown) => {
        if (current) setError(errorMessage(e, translate('agentKeys.connectedLoadFailed')))
      },
    )
    return () => {
      current = false
    }
  }, [connections, error])

  useEffect(() => {
    if (busy || confirming) return
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [busy, confirming])

  async function disconnect({ connection, reconnect }: ClientAction) {
    setBusy(true)
    setError('')
    try {
      await api.disconnectMcpClient(connection.clientId)
      posthog.capture('mcp_client_disconnected')
      setConnections((current) => current?.filter((c) => c.clientId !== connection.clientId) ?? null)
      if (reconnect) onReconnect(connection)
    } catch (e) {
      setError(errorMessage(e, t('agentKeys.connectedDisconnectFailed')))
    } finally {
      setBusy(false)
    }
  }

  const target = confirming?.connection
  const reconnect = confirming?.reconnect
  const loading = !connections && !error

  return (
    <SettingsCard className="rounded-panel">
      <CardHeader className="sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t('connections.accessTitle')}</CardTitle>
          <Button
            size="sm"
            variant="bare"
            className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
            disabled={loading || busy}
            onClick={refresh}
          >
            <SyncIcon /> {t('workspace.refresh')}
          </Button>
        </div>
        <CardDescription className="max-w-[65ch] text-copy">{t('connections.permissions')}</CardDescription>
      </CardHeader>

      {loading && (
        <CardRow>
          <Note role="status">{t('common.loading')}</Note>
        </CardRow>
      )}
      {error && (
        <CardRow>
          <Note role="alert" tone="error">
            {error}
          </Note>
        </CardRow>
      )}
      {connections?.map((connection) => (
        <CardRow
          key={connection.clientId}
          className="sm:px-6"
          action={
            <>
              <Button
                size="sm"
                className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
                disabled={busy}
                aria-label={t('connections.reconnectAria', { name: connection.name })}
                onClick={() => setConfirming({ connection, reconnect: true })}
              >
                {t('models.reconnect')}
              </Button>
              <Button
                size="sm"
                variant="bare"
                className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
                disabled={busy}
                aria-label={t('agentKeys.disconnectAria', { name: connection.name })}
                onClick={() => setConfirming({ connection, reconnect: false })}
              >
                <UnplugIcon /> {t('agentKeys.disconnect')}
              </Button>
            </>
          }
        >
          <ClientDetails connection={connection} />
        </CardRow>
      ))}
      {connections?.length === 0 && (
        <CardRow
          className="bg-sub sm:px-6"
          label={<span className="font-medium text-ink">{t('agentKeys.noConnectedRow')}</span>}
        >
          <Note size="sm" className="text-ink-soft">
            {t('agentKeys.noConnectedNote')}
          </Note>
        </CardRow>
      )}
      <ConfirmDialog
        open={!!confirming}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t(reconnect ? 'connections.reconnectTitle' : 'agentKeys.disconnectConfirmTitle', {
          name: target?.name ?? '',
        })}
        description={
          <span className="flex flex-col gap-2 [overflow-wrap:anywhere]">
            {target?.organization && (
              <strong>{t('connections.organization', { name: target.organization.name })}</strong>
            )}
            <span>{reconnect ? t('connections.reconnectBody') : t('agentKeys.disconnectConfirmDescription')}</span>
            {reconnect && hosted && <span>{t('connections.reconnectOrg', { name: hosted.org.name })}</span>}
          </span>
        }
        confirmLabel={reconnect ? t('connections.reconnectConfirm') : t('agentKeys.disconnectConfirm')}
        destructive
        onConfirm={() => {
          if (confirming) void disconnect(confirming)
          setConfirming(null)
        }}
      />
    </SettingsCard>
  )
}

function ClientDetails({ connection }: { connection: McpConnectionInfo }) {
  const t = useT()
  const hosted = useTondo()
  const { name, organization, scopes, connectedAt, lastUsedAt } = connection
  const connected = timeAgo(connectedAt)
  return (
    <span className="flex min-w-0 flex-col gap-1 text-body text-ink-soft [overflow-wrap:anywhere]">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-copy font-medium text-ink">{name}</span>
        {(!hosted || organization) && <Badge tone="outline">{t('connections.authorized')}</Badge>}
      </span>
      {organization ? (
        <span>{t('connections.organization', { name: organization.name })}</span>
      ) : (
        hosted && <span>{t('connections.unbound')}</span>
      )}
      <span>
        {t('connections.scopes')} ·{' '}
        <span className="font-mono text-label">{scopes.join(', ') || t('connections.noScopes')}</span>
      </span>
      <Note>
        {lastUsedAt === null
          ? t('connections.unused', { connected })
          : t('agentKeys.connectedUsed', { connected, used: timeAgo(lastUsedAt) })}
      </Note>
    </span>
  )
}
