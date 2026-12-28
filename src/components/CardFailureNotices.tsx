import { useEffect, useRef, useState } from 'react'
import { chatFailureId } from '../lib/agentChat'
import { authClient } from '../lib/auth'
import { useT } from '../lib/i18n'
import { useStore } from '../lib/store'

// The same failure in a toast can cover the composer on a phone. Keep
// notifying someone reading older messages, another tab, or a closed panel.
function visibleInChat(id: string) {
  const line = document.getElementById(chatFailureId(id))
  if (!line) return false
  const box = line.getBoundingClientRect()
  return box.height > 0 && line.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
}

/**
 * Says so when a board card this person queued fails while the canvas is open
 * (a repo import's cards fail on their own, long after the import window
 * closed), naming the card and why. Cards that had failed before the canvas
 * opened are not announced. Renders nothing.
 */
export function CardFailureNotices() {
  const t = useT()
  const userId = authClient.useSession().data?.user.id
  const tasks = useStore((s) => s.tasks)
  /* the tasks arrive after the canvas opens, old failures among them: only
     a failure stamped after opening (server clock, a little slack) is news */
  const [openedAt] = useState(() => Date.now() - 2000)
  const seen = useRef(new Map<string, number>())
  useEffect(() => {
    const fresh = tasks.filter(
      (task) =>
        task.queuedBy && task.failedAt && task.failedAt >= openedAt && seen.current.get(task.id) !== task.failedAt,
    )
    for (const task of fresh) seen.current.set(task.id, task.failedAt!)
    const mine = fresh.filter((task) => userId && task.queuedByUserId === userId)
    if (!mine.length) return
    /* a failure can be a connection whose sign-in lapsed: the composer's list
       of connections reads again, so it can offer the reconnect */
    useStore.getState().allowanceChanged()
    const unseen = mine.filter((task) => !visibleInChat(task.id))
    const first = unseen[0]
    if (!first) return
    useStore
      .getState()
      .pushNotice(
        unseen.length === 1
          ? t('canvas.cardFailed', { card: first.status, reason: first.failureReason ?? '' })
          : t('canvas.cardsFailed', { count: unseen.length, reason: first.failureReason ?? '' }),
      )
  }, [tasks, userId, t, openedAt])
  return null
}
