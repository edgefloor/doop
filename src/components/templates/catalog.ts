import { useEffect, useState } from 'react'
import type { TemplateSummary } from '../../../shared/tondoTemplates'
import type { ResourceVisibility } from '../../../shared/tondoResources'
import { errorMessage } from '@/lib/api'
import { fetchTemplates } from '@/lib/tondoTemplates'

type Catalog = { groups: TemplateSummary[][]; scopes: ResourceVisibility[] }

/** Keep one tile per template and every available revision in its picker. */
function byTemplate(items: TemplateSummary[]) {
  const groups = new Map<string, TemplateSummary[]>()
  for (const item of items) {
    const versions = groups.get(item.id)
    if (versions) versions.push(item)
    else groups.set(item.id, [item])
  }
  return Array.from(groups.values(), (versions) => versions.sort((a, b) => b.version - a.version))
}

export function useTemplateCatalog(workspaceId: string | null) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    fetchTemplates(workspaceId)
      .then(({ items, scopes }) => {
        if (current) setCatalog({ groups: byTemplate(items), scopes })
      })
      .catch((cause: unknown) => {
        if (current) setError(errorMessage(cause, ''))
      })
    return () => {
      current = false
    }
  }, [workspaceId, attempt])

  function retry() {
    setError(null)
    setAttempt((n) => n + 1)
  }

  return { catalog, error, retry }
}
