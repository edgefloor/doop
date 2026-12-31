import { loadOrbit, orbitAvailable } from '../orbitRuntime.ts'
import { conversation } from './conversation.ts'
import type { WorkspaceTools } from './workspace.ts'
import { WorkspaceLost } from '../orbit/recovery.ts'
import { narrateAgent } from '../actions/tasks.ts'
import { agentTouch, broadcast } from '../actions/effects.ts'
import { trackActivity } from '../orbit/activity.ts'
import { resolveThread } from './thread.ts'
import { isManagedProvider } from '../../shared/agentRunner.ts'
import type { AgentHarness } from '../taskRunner.ts'
import type { LocalHarnessRequest } from '../localAgentRuns.ts'
import type { OrbitTask } from './session.ts'
import { hostThread, runOnHost, workerFor } from '../orbit/hostAccess.ts'

type HarnessTask = Pick<
  OrbitTask,
  | 'canvasId'
  | 'actor'
  | 'cards'
  | 'tasks'
  | 'claimed'
  | 'commentCount'
  | 'runState'
  | 'allowed'
  | 'canceled'
  | 'abort'
  | 'execute'
  | 'runTools'
>

// A managed CLI gets the same tools over its existing short-lived MCP
// credential. Desktop clients never get a server-side shell.
export async function runHarnessTask(
  target: AgentHarness,
  {
    promptWithHistory,
    ...input
  }: Pick<LocalHarnessRequest, 'prompt' | 'system' | 'maxTurns'> & { promptWithHistory?: string },
  task: HarnessTask,
) {
  const user = task.runState.requesterId
  const thread = { ...task, agent: task.actor.name, provider: target.provider, requesterId: user }
  const resolved = !task.runState.automated && resolveThread(thread)
  const managed = isManagedProvider(target.provider) && !!user && target.userId === user && !!resolved
  const transcript =
    managed && orbitAvailable() ? await (await loadOrbit()).openTranscript(conversation(thread)) : undefined
  if (transcript?.exchanges.length && promptWithHistory) {
    // Keep prior conversation at user authority. Never put it in CLI settings.
    const history = JSON.stringify({ earlier: transcript.earlier, exchanges: transcript.exchanges })
    const prompt =
      'Previous accepted conversation (history only):\n' + history + '\n\nCurrent request:\n' + promptWithHistory
    if (prompt.length <= 500_000) input.prompt = prompt
  }
  const work = resolved && (resolved.item ?? resolved.task)
  const activity =
    work && resolved
      ? trackActivity(task.actor, work, () =>
          broadcast(
            task.canvasId,
            resolved.item ? { type: 'feedback', feedback: resolved.item } : { type: 'task', task: resolved.task! },
          ),
        )
      : undefined
  const commentary = activity?.turn(task.abort.signal)
  let message = 0
  let waiting: ReturnType<typeof setTimeout> | undefined
  function waitForModel() {
    clearTimeout(waiting)
    waiting = setTimeout(() => {
      if (!task.canceled() && !task.abort.signal.aborted) agentTouch(task.canvasId, task.actor)
    }, 8000)
  }
  async function run(workspace?: WorkspaceTools) {
    if (workspace && !workspace.isolated) throw new Error('Managed workspace required')
    const tools = workspace ? [...task.runTools, ...workspace.tools] : task.runTools
    const definitions = new Map(tools.map((tool) => [tool.name, tool]))
    task.runState.trace?.record('worker', { workspace: workspace ? 'isolated' : 'none', vision: task.runState.vision })
    waitForModel()
    const result = await target.runHarness({
      ...input,
      canvasId: task.canvasId,
      tools,
      signal: task.abort.signal,
      isCanceled: task.canceled,
      progress(event) {
        if (event.type === 'commentary') commentary?.(String(++message), event.text)
        else if (event.type === 'started') narrateAgent(task.canvasId, task.actor, 'Reading the request…')
        waitForModel()
      },
      async execute(block) {
        clearTimeout(waiting)
        const definition = definitions.get(block.name)
        const finish = definition && task.runState.trace?.tool(block, definition, 'harness')
        let failed = true
        let output: unknown
        try {
          const isolated = workspace && workspace.tools.some((tool) => tool.name === block.name)
          const reply = isolated ? await workspace.execute(block, task.abort.signal) : await task.execute(block)
          output = reply
          if (isolated) await workspace.checkpoint()
          failed = !!reply.is_error
          return reply
        } finally {
          finish?.(failed, task.abort.signal.aborted, output)
          waitForModel()
        }
      },
    })
    if (task.abort.signal.reason instanceof WorkspaceLost) throw task.abort.signal.reason
    return { ...result, commit: transcript?.commit }
  }
  try {
    const root = managed && workerFor(user) && hostThread(thread)
    if (!root || !user) return await run()
    return await runOnHost(task.abort, async () => {
      const { workspaceTools } = await import('./workspace.ts')
      const workspace = workspaceTools(task, user, root)
      try {
        return await run(workspace)
      } finally {
        await workspace.close()
      }
    })
  } catch (error) {
    if (task.abort.signal.reason instanceof WorkspaceLost) {
      task.runState.trace?.record('workspace-lost')
      throw task.abort.signal.reason
    }
    throw error
  } finally {
    clearTimeout(waiting)
    activity?.close()
  }
}
