import { useState } from 'react'
import { api, noticeFailure } from '../lib/api'
import { useT } from '../lib/i18n'
import { posthog } from '../lib/posthog'
import { useStore } from '../lib/store'
import { isResidentLimit } from './TeamAllowance'

/** The pin and the panel act on the same thread. The room confirms a
 * resolution, so a failed request leaves the conversation in place. */
export function useThreadActions(id: string) {
  const t = useT()
  const [resolving, setResolving] = useState(false)
  async function reply(text: string, mentions: string[]) {
    try {
      await api.replyComment(id, text, mentions)
      posthog.capture('element_comment_replied')
    } catch (error) {
      if (isResidentLimit(error)) useStore.getState().setLimitWall(true)
      throw error
    }
  }

  async function resolve() {
    if (resolving) return
    setResolving(true)
    try {
      await api.resolveComment(id)
      posthog.capture('element_comment_resolved')
    } catch (error) {
      noticeFailure(t('stage.resolveFailed'))(error)
    } finally {
      setResolving(false)
    }
  }
  return { reply, resolve, resolving }
}
