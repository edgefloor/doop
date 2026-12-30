import { OrbitEnvironments } from './OrbitEnvironments'
import { useState } from 'react'
import { useUrlParam } from '../hooks/use-url-param'
import { canvasReturnPath } from '../lib/connectionPaths'
import { useT } from '../lib/i18n'
import { navigate } from '../lib/navigate'
import { useTondo } from '../lib/tondo'
import { AgentKeys } from './AgentKeys'
import { ConnectedAgents } from './ConnectedAgents'
import { ConnectModal } from './ConnectModal'
import { ModelAccountPanel } from './ModelAccount'
import { CodexSetup } from './connections/CodexSetup'
import { OrganizationChoice } from './connections/OrganizationChoice'
import { Badge } from './ui/badge'
import { AppIcon } from './ui/brand-mark'
import { Button } from './ui/button'
import { CardBody, CardDescription, CardTitle, SettingsCard } from './ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

type Section = 'clients' | 'orbit' | 'keys'

function isSection(value: string | null): value is Section {
  return value === 'clients' || value === 'orbit' || value === 'keys'
}

export function ConnectionsDashboard() {
  const t = useT()
  const hosted = useTondo()
  const [section, setSection] = useUrlParam('section', { defaultValue: 'clients', validate: isSection })

  return (
    <Tabs value={section} onValueChange={(next) => isSection(next) && setSection(next)} className="mt-5 min-w-0 gap-0">
      <TabsList
        variant="line"
        aria-label={t('connections.title')}
        className="w-full justify-start gap-1 border-b border-line p-0 group-data-horizontal/tabs:h-auto sm:gap-5 [&>*]:h-auto [&>*]:min-h-11 [&>*]:min-w-0 [&>*]:whitespace-normal [&>*]:px-1 [&>*]:py-2 [&>*]:text-body [&>*]:text-ink-soft [&>*]:after:bottom-[-1px] [&>*]:data-active:text-ink sm:[&>*]:flex-none sm:[&>*]:text-copy"
      >
        <TabsTrigger value="clients">{t('connections.clients')}</TabsTrigger>
        <TabsTrigger value="orbit">{t('settings.agentTitle')}</TabsTrigger>
        <TabsTrigger value="keys">{t('connections.keys')}</TabsTrigger>
      </TabsList>
      <TabsContent className="min-w-0" value="clients">
        <Clients key={hosted?.org.id} />
      </TabsContent>
      <TabsContent className="min-w-0" value="orbit">
        <p className="mt-5 max-w-[65ch] text-copy text-pretty text-ink-soft">{t('connections.orbitDescription')}</p>
        <ModelAccountPanel />
        <OrbitEnvironments />
      </TabsContent>
      <TabsContent className="min-w-0" value="keys">
        <AgentKeys key={hosted?.org.id} />
      </TabsContent>
    </Tabs>
  )
}

function Clients() {
  const t = useT()
  const [setup, setSetup] = useState<'codex' | 'other' | null>(null)
  const [revision, setRevision] = useState(0)

  function closeSetup() {
    setSetup(null)
    setRevision((value) => value + 1)
  }

  return (
    <>
      <SettingsCard className="rounded-panel">
        <CardBody className="sm:p-6">
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 sm:items-start">
            <AppIcon brand="codex" size={44} className="sm:row-span-2" />
            <CardTitle className="flex flex-wrap items-center gap-2">
              Codex{' '}
              <Badge
                tone="outline"
                className="rounded-full border-transparent bg-paper-deep px-2 py-0.5 text-caption whitespace-normal"
              >
                {t('connections.recommended')}
              </Badge>
            </CardTitle>
            <CardDescription className="col-span-2 mt-0 max-w-[64ch] text-copy sm:col-span-1">
              {t('connect.chooseLede')}
            </CardDescription>
          </div>
          <OrganizationChoice />
          <div className="mt-5 flex flex-col gap-2.5 xs:flex-row xs:flex-wrap sm:ml-14 [&>button]:min-h-10 [&>button]:max-w-full [&>button]:whitespace-normal pointer-coarse:[&>button]:min-h-11">
            <Button variant="primary" onClick={() => setSetup('codex')}>
              {t('connect.connectAgentTitle', { name: 'Codex' })}
            </Button>
            <Button onClick={() => setSetup('other')}>
              <AppIcon brand="mcp" size={18} />
              {t('connections.otherClients')}
            </Button>
            <Button
              variant="bare"
              className="sm:ml-auto"
              onClick={() => navigate(canvasReturnPath(location.search) ?? '/')}
            >
              {t('connections.skip')}
            </Button>
          </div>
        </CardBody>
      </SettingsCard>
      <ConnectedAgents
        key={revision}
        onReconnect={(client) => setSetup(/\bcodex\b/i.test(client.name) ? 'codex' : 'other')}
      />
      {setup === 'codex' && <CodexSetup onClose={closeSetup} />}
      {setup === 'other' && <ConnectModal onClose={closeSetup} />}
    </>
  )
}
