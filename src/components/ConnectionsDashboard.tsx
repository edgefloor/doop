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
    <Tabs
      value={section}
      onValueChange={(next) => isSection(next) && setSection(next)}
      className="mt-5 max-w-[1000px] gap-0"
    >
      <TabsList
        variant="card"
        aria-label={t('connections.title')}
        className="sm:w-fit phone:group-data-horizontal/tabs:h-12 [&>*]:max-xs:text-body [&>*]:sm:px-4"
      >
        <TabsTrigger value="clients">{t('connections.clients')}</TabsTrigger>
        <TabsTrigger value="orbit">{t('settings.agentTitle')}</TabsTrigger>
        <TabsTrigger value="keys">{t('connections.keys')}</TabsTrigger>
      </TabsList>
      <TabsContent value="clients">
        <Clients key={hosted?.org.id} />
      </TabsContent>
      <TabsContent value="orbit">
        <p className="mt-5 text-body text-ink-soft">{t('connections.orbitDescription')}</p>
        <ModelAccountPanel />
      </TabsContent>
      <TabsContent value="keys">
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
      <SettingsCard>
        <CardBody>
          <div className="flex items-start gap-3">
            <AppIcon brand="codex" size={40} />
            <div className="min-w-0">
              <CardTitle className="flex flex-wrap items-center gap-2">
                Codex <Badge tone="outline">{t('connections.recommended')}</Badge>
              </CardTitle>
              <CardDescription>{t('connect.chooseLede')}</CardDescription>
              <OrganizationChoice />
            </div>
          </div>
          <div className="mt-4 flex flex-col gap-2.5 xs:flex-row xs:flex-wrap sm:ml-[52px]">
            <Button variant="primary" className="phone:min-h-11" onClick={() => setSetup('codex')}>
              {t('connect.connectAgentTitle', { name: 'Codex' })}
            </Button>
            <Button className="phone:min-h-11" onClick={() => setSetup('other')}>
              <AppIcon brand="mcp" size={18} />
              {t('connections.otherClients')}
            </Button>
            <Button
              variant="bare"
              className="phone:min-h-11"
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
