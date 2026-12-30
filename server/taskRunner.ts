import { orbitAvailable } from './orbitRuntime.ts'
import { localProviderOn, readConnections, usableAccount, type Connections } from './agentDefaults.ts'
import { NO_CLI_AGENTS } from './cliAgentPreferences.ts'
import { managedHarnessRuns, managedHarnessWorkerFor } from './managedHarnessRuns.ts'
import { localAgentRuns, type LocalHarnessRequest } from './localAgentRuns.ts'
import {
  CLI_AGENT_NAMES,
  CLI_DEFAULT_MODEL,
  cliAgentOf,
  isClaudeEffort,
  isClaudeModel,
  localAgentKindOf,
  type CliAgentProvider,
  type LocalAgentResult,
} from '../shared/localAgent.ts'
import { MANAGED_NAMES, type ManagedProvider, type RunnerPick } from '../shared/agentRunner.ts'
import { orbitModel, type AgentModel } from './agentModel.ts'

/** A harness owns the entire session, including generation and tool sequencing. */
export interface AgentHarness {
  provider: 'claude-local' | CliAgentProvider | ManagedProvider
  label: string
  userId: string
  vision?: boolean
  runHarness(req: LocalHarnessRequest): Promise<LocalAgentResult>
  run?: never
}

export type TaskRunner = AgentHarness | (AgentModel & { runHarness?: never })

/** Resolve one requester's task before claiming it. An offline desktop keeps its queue. */
export async function pickRunner(payerId?: string, pick?: RunnerPick): Promise<TaskRunner | null> {
  // The cloud pilot may take unassigned work, never a disabled Orbit task.
  if (pick && !localAgentKindOf(pick.provider) && !orbitAvailable()) return null
  if (!payerId) return pick && localAgentKindOf(pick.provider) ? null : orbitModel(null)
  const worker = managedHarnessWorkerFor(payerId)
  if (worker) {
    return {
      provider: worker.provider,
      label: MANAGED_NAMES[worker.provider] + ' (managed)',
      userId: payerId,
      runHarness: (req) => managedHarnessRuns.start(payerId, worker, req),
    }
  }
  const connections = await readConnections(payerId).catch((err): Connections => {
    console.error('[runner] could not read the connected model accounts', err)
    return { plan: { enabled: false, model: 'default' }, accounts: [], default: undefined }
  })
  const picked =
    pick &&
    (localAgentKindOf(pick.provider)
      ? localProviderOn(connections, pick.provider)
      : usableAccount(connections, pick.provider))
  // A queued task cannot migrate from a disconnected harness to an API
  // account or from Orbit to a harness. Unpicked work uses the user's default.
  if (pick && !picked && (localAgentKindOf(pick.provider) || localAgentKindOf(connections.default))) return null
  const provider = picked ? pick.provider : connections.default
  /* the pick's model and effort apply only to the connection it named */
  const own = picked ? pick : undefined
  if (provider === 'claude-local') {
    /* the Plan never hands its work to another connection while the desktop is away */
    if (!localAgentRuns.online(payerId)) return null
    const plan = connections.plan
    const run = {
      model: own && isClaudeModel(own.model) ? own.model : plan.model,
      effort: own && isClaudeEffort(own.effort) ? own.effort : plan.effort,
    }
    return {
      provider: 'claude-local',
      label: `Claude CLI (${run.model}${run.effort ? `, ${run.effort} effort` : ''})`,
      userId: payerId,
      runHarness: (req) => localAgentRuns.start(payerId, run, req),
    }
  }
  const cliAgent = cliAgentOf(provider)
  if (cliAgent) {
    /* like the Plan, a CLI agent never hands its work on while the desktop is away */
    if (!localAgentRuns.online(payerId, cliAgent)) return null
    const preference = (connections.cli ?? NO_CLI_AGENTS)[cliAgent]
    /* a pick names a model the CLI listed, or the CLI's own default */
    const listed = (id: string | undefined) => id === CLI_DEFAULT_MODEL || (!!id && preference.models.includes(id))
    const run = { agent: cliAgent, model: own && listed(own.model) ? own.model! : preference.model }
    const name = CLI_AGENT_NAMES[cliAgent]
    return {
      provider: provider as CliAgentProvider,
      label: run.model === CLI_DEFAULT_MODEL ? name : `${name} (${run.model})`,
      userId: payerId,
      runHarness: (req) => localAgentRuns.start(payerId, run, req),
    }
  }
  const account = usableAccount(connections, provider)
  return orbitModel(account, own)
}
