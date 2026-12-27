import { useEffect, useState } from 'react'
import { api, errorMessage, type AgentKeyInfo } from '../lib/api'
import { useTondo } from '../lib/tondo'
import { posthog } from '../lib/posthog'
import { timeAgo } from '../lib/time'
import { t as translate, useT } from '../lib/i18n'
import { OrganizationChoice } from './connections/OrganizationChoice'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Note } from './ui/note'
import { CodeBlock } from './ui/code-block'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { TrashIcon } from './ui/icons'

/** The MCP config a headless client needs, with the key in place. Shown once,
 *  right after minting — the moment the person actually has the secret. */
function headlessConfig(secret: string, url: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        tondo: { type: 'http', url, headers: { Authorization: `Bearer ${secret}` } },
      },
    },
    null,
    2,
  )
}

/** Mint, list and revoke the bearer credentials for headless MCP clients. The
 *  secret appears exactly once, in the mint response — after that the list
 *  knows only each key's first characters. */
export function AgentKeys() {
  const t = useT()
  const hosted = useTondo()
  const [keys, setKeys] = useState<AgentKeyInfo[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [name, setName] = useState('')
  const [minting, setMinting] = useState(false)
  const [error, setError] = useState('')
  /* the one moment the full secret exists client-side */
  const [minted, setMinted] = useState<{ id: string; secret: string } | null>(null)
  /* the key awaiting "are you sure" — an in-app dialog, since window.confirm
     is a silent "cancel" in the desktop shell's webview */
  const [confirmRevoke, setConfirmRevoke] = useState<AgentKeyInfo | null>(null)

  // A list in flight must not overwrite a newly minted key. A failed
  // request still allows creation, but cannot tell us the list is empty.
  const loading = keys === null && !loadError
  useEffect(() => {
    if (!loading) return
    let current = true
    api.listAgentKeys().then(
      (rows) => {
        if (current) setKeys(rows)
      },
      (e: unknown) => {
        if (current) setLoadError(errorMessage(e, translate('agentKeys.loadFailed')))
      },
    )
    return () => {
      current = false
    }
  }, [loading])

  async function mint() {
    setMinting(true)
    setError('')
    try {
      const { secret, ...info } = await api.createAgentKey(name, hosted?.org.id)
      posthog.capture('agent_key_created')
      setName('')
      setMinted({ id: info.id, secret })
      setKeys((current) => [info, ...(current ?? [])])
    } catch (e) {
      setError(errorMessage(e, t('agentKeys.createFailed')))
    } finally {
      setMinting(false)
    }
  }

  async function revoke(key: AgentKeyInfo) {
    setError('')
    try {
      await api.deleteAgentKey(key.id)
      posthog.capture('agent_key_revoked')
      setKeys((current) => current?.filter((k) => k.id !== key.id) ?? null)
      setMinted((current) => (current?.id === key.id ? null : current))
    } catch (e) {
      setError(errorMessage(e, t('agentKeys.revokeFailed')))
    }
  }

  return (
    <SettingsCard className="rounded-panel">
      <CardHeader>
        <CardTitle>{t('agentKeys.title')}</CardTitle>
        <CardDescription className="max-w-[65ch] text-copy">{t('connections.keysDescription')}</CardDescription>
        <OrganizationChoice />
      </CardHeader>

      <CardRow
        className="[&_[data-slot=card-control]]:max-w-full"
        label={t('agentKeys.newKeyRow')}
        action={
          <Button
            variant="primary"
            size="sm"
            className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
            disabled={minting || loading}
            onClick={mint}
          >
            {minting ? t('agentKeys.creating') : t('agentKeys.createKey')}
          </Button>
        }
        control={
          <Input
            className="pointer-coarse:h-11"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
            placeholder={t('agentKeys.namePlaceholder')}
            maxLength={60}
            aria-label={t('agentKeys.nameAria')}
          />
        }
      >
        {error && (
          <Note role="alert" tone="error">
            {error}
          </Note>
        )}
      </CardRow>

      {minted && (
        <CardRow label={t('agentKeys.yourNewKey')}>
          <div className="min-w-0 flex-1">
            <Note role="status" tone="success" size="sm">
              {t('agentKeys.copyNow')}
            </Note>
            <CodeBlock className="mt-2" text={minted.secret} />
            <p className="mb-1.5 mt-3 text-caption font-medium text-ink-faint">{t('agentKeys.headlessConfigLabel')}</p>
            <CodeBlock text={headlessConfig(minted.secret, hosted?.config.mcp ?? `${location.origin}/mcp`)} />
          </div>
        </CardRow>
      )}

      {loading && (
        <CardRow>
          <Note role="status">{t('common.loading')}</Note>
        </CardRow>
      )}
      {loadError && (
        <CardRow
          action={
            <Button
              size="sm"
              className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
              disabled={minting}
              onClick={() => {
                setKeys(null)
                setLoadError('')
              }}
            >
              {t('common.retry')}
            </Button>
          }
        >
          <Note role="alert" tone="error">
            {loadError}
          </Note>
        </CardRow>
      )}
      {keys?.map((key) => (
        <CardRow
          key={key.id}
          label={<span className="[overflow-wrap:anywhere]">{key.name}</span>}
          action={
            <Button
              size="sm"
              variant="ghost"
              className="min-h-9 whitespace-normal pointer-coarse:min-h-11"
              aria-label={t('agentKeys.revokeAria', { name: key.name })}
              onClick={() => setConfirmRevoke(key)}
            >
              <TrashIcon /> {t('agentKeys.revoke')}
            </Button>
          }
        >
          <span className="font-mono text-body text-ink-soft">{key.start}…</span>
          {key.organization ? (
            <span className="text-body text-ink-soft [overflow-wrap:anywhere]">
              {t('connections.organization', { name: key.organization.name })}
            </span>
          ) : (
            hosted && <Note>{t('connections.unboundKey')}</Note>
          )}
          <Note>
            {key.lastUsedAt !== null
              ? t('agentKeys.createdLastUsed', { created: timeAgo(key.createdAt), used: timeAgo(key.lastUsedAt) })
              : t('agentKeys.createdNeverUsed', { created: timeAgo(key.createdAt) })}
          </Note>
        </CardRow>
      ))}
      {keys?.length === 0 && !loadError && !minted && (
        <CardRow label={t('agentKeys.noKeysRow')}>
          <Note>{t('agentKeys.noKeysNote')}</Note>
        </CardRow>
      )}
      <ConfirmDialog
        open={!!confirmRevoke}
        onOpenChange={(open) => !open && setConfirmRevoke(null)}
        title={t('agentKeys.revokeConfirmTitle', { name: confirmRevoke?.name ?? '' })}
        description={
          <>
            {confirmRevoke?.organization && (
              <span className="mb-1 block [overflow-wrap:anywhere]">
                {t('connections.organization', { name: confirmRevoke.organization.name })}
              </span>
            )}
            {t('agentKeys.revokeConfirmDescription')}
          </>
        }
        confirmLabel={t('agentKeys.revokeConfirm')}
        destructive
        onConfirm={() => {
          const target = confirmRevoke
          setConfirmRevoke(null)
          if (target) void revoke(target)
        }}
      />
    </SettingsCard>
  )
}
