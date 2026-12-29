import { useEffect, useState } from 'react'
import { api, type AgentModelCatalog, type ModelAccountKind } from './api'
import { t } from './i18n'

type Catalogs = Partial<Record<ModelAccountKind, AgentModelCatalog>>

/** Settings requests all connected accounts. The composer requests only the
 * selected account while open. Keep results local to each caller and discard
 * them immediately when credentials change, even for the same provider. */
export function useAgentCatalogs(kinds: readonly ModelAccountKind[], generation: number, enabled = true) {
  const key = JSON.stringify(kinds)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; generation: number; catalogs: Catalogs }>()
  useEffect(() => {
    if (!enabled) return
    const wanted: ModelAccountKind[] = JSON.parse(key)
    if (!wanted.length) return
    let stale = false
    const catalogs: Catalogs = {}
    void Promise.all(
      wanted.map(async (kind) => {
        try {
          catalogs[kind] = await api.agentModels(kind)
        } catch {
          catalogs[kind] = { models: [], live: false, error: t('agents.catalogFailed') }
        }
      }),
    ).then(() => {
      if (!stale) setLoaded({ key, generation, catalogs })
    })
    return () => {
      stale = true
    }
  }, [key, generation, enabled, attempt])

  function retryCatalog() {
    setLoaded(undefined)
    setAttempt((n) => n + 1)
  }

  const catalogs = loaded && loaded.key === key && loaded.generation === generation ? loaded.catalogs : {}
  return { catalogs, retryCatalog }
}
