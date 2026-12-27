import { scopeTargets } from '../../shared/cardScope'
import { useOrbitDraft } from '../lib/orbitContext'
import type { CanvasPromptContext } from '../lib/canvasPrompt'
import { canvasPrompt, copyCanvasPrompt } from '../lib/canvasPrompt'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { navigate } from '../lib/navigate'
import { useStore } from '../lib/store'
import { roleByAgentName } from '../../shared/agents'
import { useRoster } from '../hooks/use-roster'
import { posthog } from '../lib/posthog'
import { useT, type PlainMessageKey, type Translate } from '../lib/i18n'
import { canUseChatGPTPublicEndpoint, CHATGPT_CONNECTION_GUIDE, CHATGPT_PLUGINS_URL } from '../lib/chatgptConnection'
import { ClaudeDesktopInstall } from './ClaudeDesktopInstall'
import { canAddToClaudeDesktop, claudeConnectorInstallUrl } from '../lib/claudeConnection'
import { CursorInstall } from './CursorInstall'
import { CodexInstall } from './CodexInstall'
import { VibeInstall } from './VibeInstall'
import { setupBody, setupDialog, setupFooter } from './connections/setupLayout'
import { AppIcon, type AppIconBrand } from './ui/brand-mark'
import { Button } from './ui/button'
import { ChoiceList, ChoiceRow } from './ui/choice-list'
import { CodeBlock } from './ui/code-block'
import { Disclosure } from './ui/collapsible'
import { Dot } from './ui/dot'
import { CheckIcon, ChevronLeftIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalSpacer, ModalTitle } from './ui/modal'
import { cn } from '@/lib/utils'
import { isDesktopShell } from '../lib/shell'

/**
 * "Connect AI" is about agents that join the canvas from outside: Claude Code,
 * Codex, Cursor, the Claude or ChatGPT apps, or any MCP client. Pick the agent,
 * then follow its own three steps. Running Orbit on your own
 * ChatGPT or Claude plan is an account setting and lives in Settings, next to
 * the prompt bar's allowance meter — not here.
 */

type AgentId = 'claude-code' | 'claude' | 'chatgpt' | 'codex' | 'vibe' | 'cursor' | 'mcp' | 'headless'
type View = 'agents' | AgentId
type ClaudeConnection = 'desktop' | 'web'
/** how a generic MCP client signs in: a person approves it in a browser, or it sends an agent key */
type McpConnection = 'browser' | 'key'

/** a product's own name stays as it is; the generic client is named in the reader's language */
type AgentOption = {
  id: AgentId
  blurb: PlainMessageKey
  /** its app icon, as Settings → Orbit shows the providers */
  icon: AppIconBrand
} & ({ name: string } | { nameKey: PlainMessageKey })

const AGENTS: AgentOption[] = [
  { id: 'codex', name: 'Codex', blurb: 'connect.blurbCodex', icon: 'codex' },
  { id: 'claude-code', name: 'Claude Code', blurb: 'connect.blurbClaudeCode', icon: 'claude-code' },
  { id: 'claude', name: 'Claude', blurb: 'connect.blurbClaude', icon: 'claude' },
  { id: 'chatgpt', name: 'ChatGPT', blurb: 'connect.blurbChatgpt', icon: 'openai' },
  { id: 'vibe', name: 'Mistral Vibe', blurb: 'connect.blurbVibe', icon: 'mistral' },
  { id: 'cursor', name: 'Cursor', blurb: 'connect.blurbCursor', icon: 'cursor' },
  { id: 'mcp', nameKey: 'connect.otherClientName', blurb: 'connect.blurbOtherClient', icon: 'mcp' },
  { id: 'headless', nameKey: 'connect.headlessName', blurb: 'connect.blurbHeadless', icon: 'headless' },
]

const agentById = (id: AgentId): AgentOption => AGENTS.find((agent) => agent.id === id) ?? AGENTS[0]!

const agentName = (agent: AgentOption, t: Translate): string => ('name' in agent ? agent.name : t(agent.nameKey))

/** `canvasId` is optional: opened from the home dashboard there is no canvas to
 *  suggest a prompt for, and no presence connection to watch for an arrival. */
export function ConnectModal({
  canvasId,
  onClose,
  initialAgent,
  showAgentStatus = true,
}: {
  canvasId?: string
  onClose: () => void
  initialAgent?: AgentId
  /** Standalone setup can suggest a canvas without subscribing to its presence. */
  showAgentStatus?: boolean
}) {
  const [view, setView] = useState<View>(initialAgent ?? 'agents')
  const selection = useStore((s) => (canvasId && s.canvas?.id === canvasId ? s.selectedIds : undefined))
  const { context } = useOrbitDraft(canvasId ?? '')
  const task = useStore((s) => (canvasId && s.canvas?.id === canvasId ? s.composerDrafts[canvasId] : undefined))
  const handoff = context.scope || context.references?.length || task ? { ...context, task } : undefined
  const prompt = canvasId ? canvasPrompt(canvasId, view === 'codex' ? [] : selection) : ''
  return (
    <Modal size="lg" className={setupDialog()} onClose={onClose}>
      {view === 'agents' ? (
        <AgentPicker canvasId={canvasId} context={handoff} onPick={setView} />
      ) : (
        <AgentSteps
          agent={view}
          prompt={prompt}
          handoff={
            view === 'codex' && canvasId && handoff ? <CodexHandoff canvasId={canvasId} context={handoff} /> : undefined
          }
          canvasId={canvasId}
          showAgentStatus={showAgentStatus}
          onBack={() => setView('agents')}
          onClose={onClose}
        />
      )}
    </Modal>
  )
}

/* ---------- pick the agent, then its three steps ---------- */

function CodexHandoff({ canvasId, context }: { canvasId: string; context?: CanvasPromptContext }) {
  const [copied, setCopied] = useState('')
  const t = useT()
  const targets = context?.scope ? scopeTargets(context.scope) : []
  const count = targets.length
  const label =
    count === 0
      ? t('connect.canvasScope')
      : targets.some((item) => item.selector)
        ? t('panels.promptSelectionCount', { count })
        : t('connect.frameScope', { count })
  const summary = [
    label,
    context?.task?.trim() && t('connect.includesDraft'),
    context?.references?.length ? t('connect.referenceCount', { count: context.references.length }) : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-panel bg-sub p-3">
      <span className="text-label text-ink-soft" role="status">
        {copied || summary}
      </span>
      <Button size="sm" onClick={() => void copyCanvasPrompt(canvasId, [], setCopied, context)}>
        <AppIcon brand="codex" size={16} /> {t('connect.copyPrompt')}
      </Button>
    </div>
  )
}

function AgentPicker({
  canvasId,
  context,
  onPick,
}: {
  canvasId?: string
  context?: CanvasPromptContext
  onPick: (agent: AgentId) => void
}) {
  const t = useT()
  return (
    <div className={setupBody}>
      <ModalTitle>{t('connect.chooseTitle')}</ModalTitle>
      <ModalLede>{t('connect.chooseLede')}</ModalLede>
      {canvasId && <CodexHandoff canvasId={canvasId} context={context} />}
      <ChoiceList className="mt-5">
        {AGENTS.map((option) => (
          <ChoiceRow
            key={option.id}
            className="gap-3 px-3 py-3 focus-visible:-outline-offset-2 [&_span.truncate]:whitespace-normal"
            icon={<AppIcon brand={option.icon} />}
            title={agentName(option, t)}
            description={t(option.blurb)}
            onClick={() => {
              posthog.capture('connect_ai_agent_chosen', { agent: option.id })
              onPick(option.id)
            }}
          />
        ))}
      </ChoiceList>
    </div>
  )
}

interface Step {
  title: string
  body: ReactNode
  code?: string
  action?: ReactNode
}

interface StepOptions {
  handoff?: ReactNode
  claudeConnection: ClaudeConnection
  mcpConnection: McpConnection
  canvasId?: string | undefined
  /** opens AI connections → Developer keys, coming back to this canvas */
  openAgentKeys: () => void
}

/** An agent with no browser to sign in with: an agent key, sent as a bearer header. */
function agentKeySteps(t: Translate, mcpUrl: string, pointAt: Step, openAgentKeys: () => void) {
  const config = JSON.stringify(
    { mcpServers: { tondo: { type: 'http', url: mcpUrl, headers: { Authorization: 'Bearer dpk_…' } } } },
    null,
    2,
  )
  return {
    lede: t('connect.agentKeyLede'),
    steps: [
      {
        title: t('connect.agentKeyCreateTitle'),
        body: t('connect.agentKeyCreateBody'),
        action: (
          <Button variant="solid" className="mt-2.5" onClick={openAgentKeys}>
            {t('connect.agentKeyOpen')}
          </Button>
        ),
      },
      { title: t('connect.agentKeySendTitle'), body: t('connect.agentKeySendBody'), code: config },
      pointAt,
    ],
  }
}

function agentSteps(
  t: Translate,
  agent: AgentId,
  mcpUrl: string,
  prompt: string,
  { claudeConnection, mcpConnection, canvasId, openAgentKeys, handoff }: StepOptions,
): { lede: string; steps: Step[] } {
  const jsonConfig = JSON.stringify({ mcpServers: { tondo: { type: 'http', url: mcpUrl } } }, null, 2)
  const pointAt: Step = {
    title: t('connect.pointAtTitle'),
    body: prompt ? t('connect.pointAtWithPrompt') : t('connect.pointAtNoPrompt'),
    code: handoff ? undefined : prompt || undefined,
    action: handoff,
  }
  switch (agent) {
    case 'claude-code':
      return {
        lede: t('connect.claudeCodeLede'),
        steps: [
          {
            title: t('connect.claudeCodeAddTitle'),
            body: (
              <>
                {t('connect.claudeCodeAddBefore')}
                <code>tondo</code>
                {t('connect.claudeCodeAddAfter')}
              </>
            ),
            code: `claude mcp add --transport http tondo "${mcpUrl}"`,
          },
          {
            title: t('connect.claudeCodeSignInTitle'),
            body: (
              <>
                {t('connect.claudeCodeSignInBefore')}
                <code>/mcp</code>
                {t('connect.claudeCodeSignInPick')}
                <strong>tondo</strong>
                {t('connect.claudeCodeSignInThen')}
                {/* Claude Code's own menu label, which it shows in English */}
                <strong>Authenticate</strong>
                {t('connect.claudeCodeSignInAfter')}
              </>
            ),
          },
          pointAt,
        ],
      }
    case 'claude':
      if (claudeConnection === 'desktop') {
        return {
          lede: t('connect.claudeDesktopLede'),
          steps: [
            {
              title: t('connect.claudeDesktopAddTitle'),
              body: t('connect.claudeDesktopAddBody'),
              action: <ClaudeDesktopInstall mcpUrl={mcpUrl} />,
            },
            {
              title: t('connect.claudeDesktopConnectTitle'),
              body: t('connect.claudeDesktopConnectBody'),
            },
            {
              ...pointAt,
              body: prompt ? t('connect.claudeDesktopPointWithPrompt') : t('connect.claudeDesktopPointNoPrompt'),
            },
          ],
        }
      }
      if (!claudeConnectorInstallUrl(mcpUrl)) {
        return {
          lede: t('connect.claudePublicLede'),
          steps: [
            {
              title: t('connect.claudeLocalTitle'),
              body: t('connect.claudeLocalBody'),
            },
          ],
        }
      }
      return {
        lede: t('connect.claudeWebLede'),
        steps: [
          {
            title: t('connect.claudeWebAddTitle'),
            body: t('connect.claudeWebAddBody'),
            action: (
              <Button asChild variant="solid" className="mt-2.5">
                <a
                  href={claudeConnectorInstallUrl(mcpUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => posthog.capture('claude_connector_opened')}
                >
                  {t('connect.addToClaude')}
                </a>
              </Button>
            ),
          },
          {
            title: t('connect.approveSignInTitle'),
            body: t('connect.claudeWebApproveBody'),
          },
          {
            ...pointAt,
            body: prompt ? t('connect.claudeWebPointWithPrompt') : t('connect.claudeWebPointNoPrompt'),
          },
        ],
      }
    case 'chatgpt':
      if (!canUseChatGPTPublicEndpoint(mcpUrl)) {
        return {
          lede: t('connect.chatgptPublicLede'),
          steps: [
            {
              title: t('connect.chatgptReachTitle'),
              body: t('connect.chatgptReachBody'),
              code: mcpUrl,
              action: (
                <Button asChild variant="solid" className="mt-2.5">
                  <a href={CHATGPT_CONNECTION_GUIDE} target="_blank" rel="noopener noreferrer">
                    {t('connect.chatgptGuide')}
                  </a>
                </Button>
              ),
            },
          ],
        }
      }
      return {
        lede: t('connect.chatgptLede'),
        steps: [
          {
            title: t('connect.chatgptOpenTitle'),
            body: (
              <>
                {t('connect.chatgptOpenBefore')}
                <strong>+</strong>
                {t('connect.chatgptOpenMiddle')}
                {/* ChatGPT's own menu label */}
                <strong>Add custom MCP server</strong>
                {t('connect.chatgptOpenAfter')}
              </>
            ),
            action: (
              <Button asChild variant="solid" className="mt-2.5">
                <a
                  href={CHATGPT_PLUGINS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => posthog.capture('chatgpt_connection_opened')}
                >
                  {t('connect.chatgptOpenButton')}
                </a>
              </Button>
            ),
          },
          {
            title: t('connect.chatgptAddTitle'),
            body: (
              <>
                {t('connect.chatgptAddBefore')}
                <strong>Tondo</strong>
                {t('connect.chatgptAddDescribe')}
                <strong>OAuth</strong>
                {t('connect.chatgptAddReview')}
                {/* ChatGPT's own button label */}
                <strong>Create as a plugin</strong>
                {t('connect.chatgptAddAfter')}
              </>
            ),
            code: mcpUrl,
          },
          {
            ...pointAt,
            body: prompt ? t('connect.chatgptPointWithPrompt') : t('connect.chatgptPointNoPrompt'),
          },
        ],
      }
    case 'codex':
      return {
        lede: t('connect.codexLede'),
        steps: [
          {
            title: t('connect.codexAddTitle'),
            body: t('connect.codexAddBody'),
            action: <CodexInstall mcpUrl={mcpUrl} canvasId={canvasId} />,
          },
          {
            title: t('connect.codexSignInTitle'),
            body: t('connect.codexSignInBody'),
            code: 'codex mcp login tondo',
          },
          pointAt,
        ],
      }
    case 'vibe':
      return {
        lede: t('connect.vibeLede'),
        steps: [
          {
            title: t('connect.vibeAddTitle'),
            body: t('connect.vibeAddBody'),
            action: <VibeInstall mcpUrl={mcpUrl} canvasId={canvasId} />,
          },
          {
            title: t('connect.vibeSignInTitle'),
            body: t('connect.vibeSignInBody'),
            code: '/mcp login tondo',
          },
          pointAt,
        ],
      }
    case 'cursor':
      return {
        lede: t('connect.cursorLede'),
        steps: [
          {
            title: t('connect.cursorAddTitle'),
            body: t('connect.cursorAddBody'),
            action: <CursorInstall mcpUrl={mcpUrl} />,
          },
          {
            title: t('connect.approveSignInTitle'),
            body: t('connect.cursorApproveBody'),
          },
          {
            ...pointAt,
            body: prompt ? t('connect.cursorPointWithPrompt') : t('connect.cursorPointNoPrompt'),
          },
        ],
      }
    case 'headless':
      return agentKeySteps(t, mcpUrl, pointAt, openAgentKeys)
    case 'mcp':
      if (mcpConnection === 'key') return agentKeySteps(t, mcpUrl, pointAt, openAgentKeys)
      return {
        lede: t('connect.mcpLede'),
        steps: [
          {
            title: t('connect.mcpConfigTitle'),
            body: (
              <>
                {t('connect.mcpConfigBefore')}
                <code>tondo</code>
                {t('connect.mcpConfigAfter')}
              </>
            ),
            code: jsonConfig,
          },
          {
            title: t('connect.approveSignInTitle'),
            body: t('connect.mcpApproveBody'),
          },
          pointAt,
        ],
      }
  }
}

function AgentSteps({
  agent,
  prompt,
  handoff,
  canvasId,
  showAgentStatus,
  onBack,
  onClose,
}: {
  agent: AgentId
  prompt: string
  handoff?: ReactNode
  canvasId?: string
  showAgentStatus: boolean
  onBack: () => void
  onClose: () => void
}) {
  const t = useT()
  const option = agentById(agent)
  const name = agentName(option, t)
  const mcpUrl = `${location.origin}/mcp`
  const [claudeConnection, setClaudeConnection] = useState<ClaudeConnection>(() =>
    canAddToClaudeDesktop() || !claudeConnectorInstallUrl(mcpUrl) ? 'desktop' : 'web',
  )
  const [mcpConnection, setMcpConnection] = useState<McpConnection>('browser')
  /* a browser keeps these steps open beside the new tab; the desktop shell's
     tabs hold canvases only, and the system browser may not be signed in, so
     there it goes in place and the back link returns to the canvas */
  const openAgentKeys = () => {
    const from = canvasId ? `&from=${encodeURIComponent(`/c/${canvasId}`)}` : ''
    if (isDesktopShell()) navigate(`/connections?section=keys${from}`)
    else window.open('/connections?section=keys', '_blank', 'noopener')
  }
  const { lede, steps } = agentSteps(t, agent, mcpUrl, prompt, {
    handoff,
    claudeConnection,
    mcpConnection,
    canvasId,
    openAgentKeys,
  })
  return (
    <>
      <div className={setupBody}>
        <div className="flex items-start gap-3">
          <AppIcon brand={option.icon} size={40} />
          <div>
            <ModalTitle>{t('connect.connectAgentTitle', { name })}</ModalTitle>
            <ModalLede className="mt-1">{lede}</ModalLede>
          </div>
        </div>

        {agent === 'claude' && (
          <MethodSwitch
            label={t('connect.claudeMethodAria')}
            value={claudeConnection}
            onChange={setClaudeConnection}
            options={[
              { id: 'web', label: t('connect.connectOnline') },
              { id: 'desktop', label: t('connect.desktopApp') },
            ]}
          />
        )}
        {agent === 'mcp' && (
          <MethodSwitch
            label={t('connect.mcpMethodAria')}
            value={mcpConnection}
            onChange={setMcpConnection}
            options={[
              { id: 'browser', label: t('connect.mcpBrowser') },
              { id: 'key', label: t('connect.mcpAgentKey') },
            ]}
          />
        )}

        <ol className="mt-6">
          {steps.map((step, i) => (
            <li
              key={step.title}
              className={cn(
                'grid grid-cols-[26px_minmax(0,1fr)] gap-2.5 sm:gap-3.5',
                i > 0 && 'mt-3.5 border-t border-line-soft pt-3.5',
              )}
            >
              <span className="mt-px grid size-[26px] place-items-center rounded-full bg-ink text-label font-semibold text-paper">
                {i + 1}
              </span>
              <div>
                <h4 className="text-copy font-semibold text-ink">{step.title}</h4>
                <p className="mt-0.5 text-body leading-normal text-ink-soft [&_code]:rounded-tag [&_code]:bg-paper-deep [&_code]:px-1 [&_code]:font-mono [&_code]:text-caption [&_code]:text-ink">
                  {step.body}
                </p>
                {step.code && <CodeBlock text={step.code} className="mt-2.5" />}
                {step.action}
              </div>
            </li>
          ))}
        </ol>

        {agent === 'claude' && claudeConnection === 'web' && claudeConnectorInstallUrl(mcpUrl) && (
          <Disclosure label={t('connect.connectionHelp')} className="mt-4 text-label leading-relaxed text-ink-soft">
            <p>
              {t('connect.helpBefore')}
              {/* Claude's own menu path */}
              <strong>Customize → Connectors → Add custom connector</strong>
              {t('connect.helpAfter')}
            </p>
            <CodeBlock text={mcpUrl} className="mt-2" />
          </Disclosure>
        )}
      </div>

      <ModalActions className={setupFooter}>
        {canvasId && showAgentStatus ? <AgentArrival name={name} /> : <ModalSpacer />}
        <Button variant="bare" size="sm" className="gap-1 px-2" onClick={onBack}>
          <ChevronLeftIcon width={14} height={14} />
          {t('common.back')}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {t('connect.done')}
        </Button>
      </ModalActions>
    </>
  )
}

/* ---------- shared pieces ---------- */

/** The pressed-button pair that picks how an agent connects (Claude's app
 *  or online; a generic client's browser sign-in or agent key). */
function MethodSwitch<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: T
  onChange: (value: T) => void
  options: { id: T; label: string }[]
}) {
  return (
    <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label={label}>
      {options.map((option) => (
        <Button
          key={option.id}
          size="sm"
          variant={value === option.id ? 'solid' : 'ghost'}
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  )
}

/** Live connection status: flips the moment an outside (non-resident) agent
 *  joins this canvas's presence, so nobody is left wondering whether the
 *  OAuth dance actually worked. */
function AgentArrival({ name }: { name?: string }) {
  const t = useT()
  const presences = useStore((s) => s.presences)
  const roster = useRoster()
  const arrived = useMemo(
    () => Object.values(presences).find((p) => p.kind === 'agent' && !roleByAgentName(p.name, roster)),
    [presences, roster],
  )
  return arrived ? (
    <span
      role="status"
      className="mr-auto inline-flex items-center gap-[7px] text-body max-xs:basis-full [overflow-wrap:anywhere] text-success-ink"
    >
      <CheckIcon size={14} />
      {t('connect.arrived', { name: arrived.name })}
    </span>
  ) : (
    <span
      role="status"
      className="mr-auto inline-flex items-center gap-[7px] text-body max-xs:basis-full [overflow-wrap:anywhere] text-ink-soft"
    >
      <Dot className="motion-safe:animate-[arrival-pulse_1.6s_ease-in-out_infinite] bg-brand" />{' '}
      {t('connect.listening', { name: name ?? t('connect.yourAgent') })}
    </span>
  )
}
