import { useCallback, useEffect, useRef, useState } from 'react'
import { posthog } from '../lib/posthog'
import { navigate } from '../lib/navigate'
import { BrandMark, type Brand } from './ui/brand-mark'
import { EffortSlider } from './ConnectionTable'
import { ModelAccountPanel } from './ModelAccount'
import { useAgentCatalogs } from '../lib/agentCatalogs'
import { useStore } from '../lib/store'
import { useAgentRunners, useRunnerPick } from '../lib/runnerPick'
import {
  harnessName,
  isManagedProvider,
  resolveRunnerPick,
  runnerEfforts,
  type AgentRunner,
  type RunnerOption,
  type RunnerProvider,
} from '../../shared/agentRunner'
import { isCustomProviderKind } from '../../shared/customProvider'
import { CLI_DEFAULT_MODEL, isLocalProvider } from '../../shared/localAgent'
import { useT, type PlainMessageKey } from '@/lib/i18n'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { AlertIcon, CirclePlusIcon, GearIcon, ServerIcon, SyncIcon } from './ui/icons'
import { Modal, ModalLede, ModalTitle } from './ui/modal'
import { cn } from '@/lib/utils'
import { MenuButton } from './ui/menu-button'

/* the brand mark each connection's models wear in the picker */
const PROVIDER_MARK: Partial<Record<RunnerProvider, Brand>> = {
  'claude-local': 'claude',
  'opencode-local': 'opencode',
  'anthropic-key': 'claude',
  chatgpt: 'openai',
  'openai-key': 'openai',
  'gemini-key': 'gemini',
  'openrouter-key': 'openrouter',
  'deepseek-key': 'deepseek',
  'kimi-key': 'kimi',
  'kimi-code': 'kimi',
  'mistral-key': 'mistral',
  'mistral-sub': 'mistral',
}

/* the effort ids stay as sent to the server; only their names are translated */
const EFFORT_NAMES: Record<string, PlainMessageKey> = {
  low: 'models.effortLow',
  medium: 'models.effortMedium',
  high: 'models.effortHigh',
  xhigh: 'models.effortXhigh',
  max: 'models.effortMax',
}
const EFFORT_BLURBS: Record<string, PlainMessageKey> = {
  low: 'models.effortLowBlurb',
  medium: 'models.effortMediumBlurb',
  high: 'models.effortHighBlurb',
  xhigh: 'models.effortXhighBlurb',
}
/* the Claude Plan's dial reads differently: it is the CLI's own levels */
const CLAUDE_EFFORT_BLURBS: Record<string, PlainMessageKey> = {
  low: 'models.claudeEffortLowBlurb',
  medium: 'models.claudeEffortMediumBlurb',
  high: 'models.claudeEffortHighBlurb',
  xhigh: 'models.claudeEffortXhighBlurb',
  max: 'models.claudeEffortMaxBlurb',
}

function modelName(models: RunnerOption[], id: string): string {
  return models.find((m) => m.id === id)?.name ?? id
}

function ConnectionMark({ provider }: { provider: RunnerProvider }) {
  const mark = PROVIDER_MARK[provider]
  return mark ? <BrandMark brand={mark} size={14} className="shrink-0" /> : <ServerIcon size="rail" aria-hidden />
}

function RetryItem({ message, retry, action }: { message: string; retry?: () => void; action?: string }) {
  const t = useT()
  return (
    <DropdownMenuItem
      disabled={!retry}
      className="text-ink-soft pointer-coarse:min-h-11"
      onSelect={(event) => {
        event.preventDefault()
        // The retry item disappears on success. Keep the arrow keys in the menu.
        if (event.target instanceof HTMLElement) event.target.closest<HTMLElement>('[role="menu"]')?.focus()
        retry?.()
      }}
    >
      <span role="status" className="min-w-0 flex-1 text-label [overflow-wrap:anywhere]">
        {message}
      </span>
      <span className="flex items-center gap-1 text-ink">
        <SyncIcon size="rail" aria-hidden /> {retry ? (action ?? t('common.retry')) : t('common.loading')}
      </span>
    </DropdownMenuItem>
  )
}

/** Keep the account beside its models while scrolling long catalogs. An offline
 * desktop can queue work. A signed-out subscription cannot run a task at all. */
function ConnectionModels({
  runner,
  models,
  model,
  onChoose,
  onReconnect,
  onRefresh,
  catalogError,
  retryCatalog,
}: {
  runner: AgentRunner
  models: RunnerOption[]
  model?: string
  onChoose: (runner: AgentRunner, model: string) => void
  onReconnect: (runner: AgentRunner) => void
  onRefresh?: () => void
  catalogError?: string
  retryCatalog: () => void
}) {
  const t = useT()
  const name = harnessName(runner.provider) ?? runner.name
  const offline = runner.online === false
  const key = !isCustomProviderKind(runner.provider) && runner.provider.endsWith('-key')
  const status = runner.signedOut
    ? t('agents.signedOut')
    : offline
      ? t('agents.offline')
      : runner.online
        ? t('agents.online')
        : null
  return (
    <div>
      <DropdownMenuCaption className="sticky top-0 z-10 flex items-center gap-2 bg-surface py-2 text-body font-medium text-ink">
        <ConnectionMark provider={runner.provider} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {name}
          {key && <span className="text-caption font-normal text-ink-soft"> · {t('models.apiKeyAria')}</span>}
          {runner.email && (
            <span className="ph-no-capture ph-mask block text-caption font-normal text-ink-soft">{runner.email}</span>
          )}
        </span>
        {status && (
          <span
            className={cn(
              'text-label font-normal text-ink-soft',
              offline && 'text-warning-ink',
              runner.signedOut && 'text-accent-ink',
            )}
          >
            {status}
          </span>
        )}
      </DropdownMenuCaption>
      {runner.signedOut ? (
        <DropdownMenuItem className="pl-8 text-brand pointer-coarse:min-h-11" onSelect={() => onReconnect(runner)}>
          {t('agents.reconnect', { name })}
        </DropdownMenuItem>
      ) : (
        <>
          {offline && <RetryItem message={t('agents.desktopWait')} action={t('agents.checkAgain')} retry={onRefresh} />}
          {catalogError && <RetryItem message={catalogError} retry={retryCatalog} />}
          <DropdownMenuRadioGroup aria-label={name} value={model ?? ''} onValueChange={(id) => onChoose(runner, id)}>
            {model && !models.some((option) => option.id === model) && (
              <DropdownMenuRadioItem value={model} className="pl-8" description={t('agents.notListed')} disabled>
                {model}
              </DropdownMenuRadioItem>
            )}
            {models.map((m) => (
              <DropdownMenuRadioItem
                key={m.id}
                value={m.id}
                title={m.blurb}
                aria-label={`${m.name} · ${name}`}
                className="scroll-mt-14 pl-8 data-[state=checked]:font-medium data-[state=checked]:text-brand pointer-coarse:min-h-11"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">{m.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      )}
    </div>
  )
}

/** This browser's pick travels with the card. Comments and automations continue
 * to run on the Settings default. Never silently move a pick to a different
 * account just because its sign-in expired or its desktop went offline. */
export function ModelPicker({ disabled = false }: { disabled?: boolean }) {
  const state = useAgentRunners()
  return <ConnectionPicker disabled={disabled} state={state} />
}

// The canvas keeps reading connections while replying. An expired reply
// can be reconnected even while its new-task picker is unmounted.
export function ConnectionPicker({
  disabled,
  state,
}: {
  disabled: boolean
  state: ReturnType<typeof useAgentRunners>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [setup, setSetup] = useState<AgentRunner | 'new' | null>(null)
  const closeSetup = useCallback(() => setSetup(null), [])
  const trigger = useRef<HTMLButtonElement>(null)
  const { runners, failed, retrying, retry } = state
  const stored = useRunnerPick((s) => s.stored)
  const setPick = useRunnerPick((s) => s.setPick)
  const resolved = resolveRunnerPick(runners, stored)
  /* the picked account's live catalog, asked for once the menu opens; the
     other connections show their curated menus */
  const liveKind =
    resolved && !resolved.runner.signedOut && !isLocalProvider(resolved.runner.provider)
      ? resolved.runner.provider
      : undefined
  const generation = useStore((s) => s.allowanceVersion)
  const { catalogs, retryCatalog } = useAgentCatalogs(liveKind ? [liveKind] : [], generation, open && !failed)
  const catalog = liveKind && catalogs[liveKind]
  /* The live catalog is also the metadata used when the composer submits a
     task. Keep that external store current when a model's efforts change. */
  useEffect(() => {
    if (liveKind !== 'mistral-sub' || !catalog?.live) return
    useRunnerPick.setState((state) =>
      state.runners
        ? {
            runners: {
              ...state.runners,
              runners: state.runners.runners.map((runner) =>
                runner.provider === liveKind ? { ...runner, models: catalog.models } : runner,
              ),
            },
          }
        : state,
    )
  }, [liveKind, catalog])
  const modelsOf = (runner: AgentRunner): RunnerOption[] =>
    runner.provider === liveKind && catalog?.live ? catalog.models : runner.models

  const harness = harnessName(resolved?.runner.provider ?? runners?.default)
  const agent = harness ?? t('panels.activityTondoAgent')
  const current = resolved?.runner
  const model =
    resolved &&
    (isLocalProvider(resolved.runner.provider) && resolved.pick.model === CLI_DEFAULT_MODEL
      ? t('models.effortDefault')
      : modelName(modelsOf(resolved.runner), resolved.pick.model ?? ''))
  const name = harness ?? current?.name
  const status = failed
    ? t('agents.connectionFailed')
    : current?.signedOut
      ? t('agents.signedOut')
      : current?.online === false
        ? t('agents.offline')
        : null
  const efforts = resolved ? runnerEfforts(resolved.runner, resolved.pick.model ?? resolved.runner.model) : undefined
  const effort = resolved?.pick.effort
  const effortKey = effort && EFFORT_NAMES[effort]
  const effortLabel = effortKey ? t(effortKey) : efforts?.find((option) => option.id === effort)?.name
  const fallback = stored && current && stored.provider !== current.provider
  const fallbackMessage = fallback ? t('agents.fallback', { name: name ?? agent }) : null
  const label = [name ?? agent, model, status ?? effortLabel, fallbackMessage].filter(Boolean).join(' · ')
  const connections = runners?.runners ?? []
  const ordered = current ? [current, ...connections.filter((runner) => runner !== current)] : connections
  const orbit = ordered.filter((runner) => !isLocalProvider(runner.provider))
  const external = ordered.filter((runner) => isLocalProvider(runner.provider))
  const groups = [
    { title: t('models.orbitModels'), list: orbit },
    { title: t('models.externalAgents'), list: external },
  ]
  if (isLocalProvider(current?.provider)) groups.reverse()

  function choose(runner: AgentRunner, model: string) {
    const effort = resolved?.runner.provider === runner.provider ? resolved.pick.effort : runner.effort
    setPick({ provider: runner.provider, model, ...(effort ? { effort } : {}) })
    posthog.capture('agent_runner_picked', { provider: runner.provider, model, via: 'composer' })
  }

  function chooseEffort(effort: string) {
    if (!resolved) return
    setPick({ ...resolved.pick, effort })
    posthog.capture('agent_effort_changed', { effort, provider: resolved.runner.provider, via: 'composer' })
  }

  const effortBlurbs = current?.provider === 'claude-local' ? CLAUDE_EFFORT_BLURBS : EFFORT_BLURBS
  function connection(runner: AgentRunner) {
    const active = runner === current
    return (
      <div key={runner.provider} className="border-b border-line-soft pb-1.5 last:border-0 last:pb-0">
        <ConnectionModels
          runner={runner}
          models={modelsOf(runner)}
          model={active ? resolved?.pick.model : undefined}
          onChoose={choose}
          onReconnect={setSetup}
          onRefresh={retrying ? undefined : retry}
          catalogError={active ? catalog?.error : undefined}
          retryCatalog={retryCatalog}
        />
        {active && !runner.signedOut && !!efforts?.length && (
          <EffortSlider
            efforts={efforts.map((e) => {
              const name = EFFORT_NAMES[e.id]
              const blurb = effortBlurbs[e.id]
              return {
                id: e.id,
                name: name ? t(name) : e.name,
                blurb: blurb ? t(blurb) : t('models.effortServerDefault'),
              }
            })}
            effort={effort}
            onEffort={chooseEffort}
          />
        )}
      </div>
    )
  }

  // Operator-managed pilots always run the cloud CLI and have no model picker.
  if (isManagedProvider(runners?.default)) return <span className="truncate text-caption text-ink-soft">{agent}</span>

  function settings() {
    const from = /^\/c\/[A-Za-z0-9_-]+$/.test(location.pathname) ? `&from=${encodeURIComponent(location.pathname)}` : ''
    navigate(`/settings?pane=agent${from}`)
  }

  return (
    <>
      <DropdownMenu onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <MenuButton
            ref={trigger}
            variant="quiet"
            disabled={disabled || (!runners && !failed)}
            aria-label={t('panels.modelAria', { label })}
            title={label}
            className={cn(
              'h-8 min-w-0 shrink gap-1 px-1 text-left phone:min-h-10',
              (status || fallback) && 'text-warning-ink',
            )}
            icon={
              status || fallback ? (
                <AlertIcon size="rail" aria-hidden className="shrink-0" />
              ) : (
                current && <ConnectionMark provider={current.provider} />
              )
            }
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium leading-4">
                {failed ? t('common.retry') : (status ?? model ?? agent)}
              </span>
              {name && (
                <span className="flex h-3.5 flex-wrap overflow-hidden text-caption leading-3.5 text-ink-soft">
                  <span className="truncate">{name}</span>
                  {!status && effortLabel && <span className="whitespace-pre"> · {effortLabel}</span>}
                </span>
              )}
            </span>
          </MenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="flex flex-col overflow-hidden">
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {failed ? (
              <RetryItem message={t('agents.connectionFailed')} retry={retrying ? undefined : retry} />
            ) : !runners ? (
              <DropdownMenuCaption role="status">{t('common.loading')}</DropdownMenuCaption>
            ) : !connections.length ? (
              <DropdownMenuCaption className="pb-2 text-body text-ink-soft">
                {t('panels.modelNoAccount')}
              </DropdownMenuCaption>
            ) : (
              <>
                {fallback && (
                  <DropdownMenuCaption className="text-warning-ink [overflow-wrap:anywhere]">
                    {fallbackMessage}
                  </DropdownMenuCaption>
                )}
                {groups.map(
                  ({ title, list }) =>
                    list.length > 0 && (
                      <div key={title}>
                        <DropdownMenuCaption className="text-ink-soft">{title}</DropdownMenuCaption>
                        {list.map(connection)}
                      </div>
                    ),
                )}
              </>
            )}
          </div>
          <DropdownMenuSeparator className="shrink-0" />
          {runners && !connections.length && !failed ? (
            <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => setSetup('new')}>
              <CirclePlusIcon size="rail" aria-hidden />
              {t('panels.modelConnect')}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={settings}>
              <GearIcon size="rail" aria-hidden />
              {t('panels.modelSettings')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {setup && <ConnectionSetup setup={setup} onClose={closeSetup} restoreFocus={() => trigger.current?.focus()} />}
    </>
  )
}

/** The picker and the expired-account notice share the same in-place repair. */
export function ConnectionSetup({
  setup,
  onClose,
  restoreFocus,
}: {
  setup: AgentRunner | 'new'
  onClose: () => void
  restoreFocus: () => void
}) {
  const t = useT()
  return (
    <Modal
      size={setup === 'new' ? 'xl' : 'md'}
      onClose={onClose}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        restoreFocus()
      }}
    >
      <ModalTitle>{setup === 'new' ? t('agents.connections') : t('agents.reconnect', { name: setup.name })}</ModalTitle>
      <ModalLede>
        {setup === 'new' ? t('settings.agentBlurb') : t('panels.promptSignedOut', { name: setup.name })}
      </ModalLede>
      <ModelAccountPanel {...(setup === 'new' ? {} : { reconnect: setup.provider, onChange: onClose })} />
    </Modal>
  )
}
