import { eq } from 'drizzle-orm'
import type { Exchange, SessionOptions } from '../../packages/orbit/index.ts'
import { resolveThread, type Thread } from './thread.ts'
import * as actions from '../actions.ts'
import { db } from '../db/index.ts'
import { orbitSessions } from '../db/schema.ts'
import { store } from '../store.ts'

function withGuidance(text: string, work: { guidance?: { text: string }[] } | undefined) {
  return [text, ...(work?.guidance ?? []).map((g) => g.text)].join('\n\n')
}

export function conversation(thread: Thread): SessionOptions<string>['session'] {
  const resolved = resolveThread(thread)
  if (!resolved) return
  const { task, item, requesterId } = resolved
  const { canvasId, agent, provider } = thread
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  const taskId = item?.taskId ?? task!.id
  const { workspaceId } = canvas
  const scope = JSON.stringify([workspaceId, requesterId, agent, provider])
  let writable = !item
  return {
    get prompt() {
      return withGuidance(item?.text ?? task!.status, item ?? task)
    },
    store: {
      async load() {
        // A fresh run of a card starts over. Only an explicit reply resumes it.
        if (!item) return
        const [row] = db ? await db.select().from(orbitSessions).where(eq(orbitSessions.taskId, taskId)) : []
        if (row) {
          writable = row.canvasId === canvasId && row.scope === scope
          return writable ? row.snapshot : undefined
        }
        // A follow-up alone would hide the original task on subsequent replies.
        writable = !!task?.reply && (!task.runner || task.runner.provider === provider)
      },
      async save(snapshot) {
        if (!db || !writable) return
        const current = store.getCanvas(canvasId)
        if (!current || current.workspaceId !== workspaceId) return
        await db
          .insert(orbitSessions)
          .values({ canvasId, taskId, scope, snapshot })
          .onConflictDoUpdate({
            target: orbitSessions.taskId,
            set: { scope, snapshot },
            setWhere: eq(orbitSessions.canvasId, canvasId),
          })
      },
    },
    async seed(): Promise<Exchange[]> {
      if (!writable || !item || !task?.reply) return []
      const earlier = (await actions.feedback(canvasId))
        .filter(
          (f) =>
            f.canvasId === canvasId &&
            f.taskId === taskId &&
            f.fromUserId === requesterId &&
            f.agentName === agent &&
            (!f.claimedBy || f.claimedBy === agent) &&
            f.claimedByResident !== false &&
            (!f.runner || f.runner.provider === provider) &&
            f.completedAt &&
            !f.failedAt &&
            f.reply &&
            f.at < item.at,
        )
        .sort((a, b) => a.at - b.at)
      return [
        { prompt: withGuidance(task.status, task), reply: task.reply },
        ...earlier.map((f) => ({ prompt: withGuidance(f.text, f), reply: f.reply! })),
      ]
    },
  }
}
