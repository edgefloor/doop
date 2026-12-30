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
  prompt: Pick<LocalHarnessRequest, 'prompt' | 'system' | 'maxTurns'>,
  task: HarnessTask,
) {
  const request: LocalHarnessRequest = {
    ...prompt,
    canvasId: task.canvasId,
    tools: task.runTools,
    execute: task.execute,
    signal: task.abort.signal,
    isCanceled: task.canceled,
  }
  const user = task.runState.requesterId
  if (
    !isManagedProvider(target.provider) ||
    !user ||
    target.userId !== user ||
    !workerFor(user) ||
    task.runState.automated
  )
    return target.runHarness(request)
  const root = hostThread({ ...task, agent: task.actor.name, provider: target.provider, requesterId: user })
  if (!root) return target.runHarness(request)
  return runOnHost(task.abort, async () => {
    const { workspaceTools } = await import('./workspace.ts')
    const workspace = workspaceTools(task, user, root)
    try {
      if (!workspace.isolated) throw new Error('Managed workspace required')
      const names = new Set(workspace.tools.map((t) => t.name))
      return await target.runHarness({
        ...request,
        tools: [...request.tools, ...workspace.tools],
        async execute(block) {
          if (!names.has(block.name)) return request.execute(block)
          const reply = await workspace.execute(block, task.abort.signal)
          await workspace.checkpoint()
          return reply
        },
      })
    } finally {
      await workspace.close()
    }
  })
}
