import { useEffect, useState } from 'react'
import { learnApi } from '../../../shared/learn'

export function useLearnVisible(userId?: string) {
  const [visibleFor, setVisibleFor] = useState<string>()
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    const { signal } = controller
    fetch(learnApi.status, { signal, cache: 'no-store' })
      .then(async (response) => {
        if (response.ok && (await response.json()).visible && !signal.aborted) setVisibleFor(userId)
      })
      .catch(() => {
        // The dashboard still works when the catalog is unavailable.
      })
    return () => controller.abort()
  }, [userId])
  return !!userId && visibleFor === userId
}
