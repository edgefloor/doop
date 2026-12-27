import { useEffect, useState } from 'react'
import type { WorkspaceSummary } from '../../../shared/types'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { navigate } from '../../lib/navigate'
import { useTondo } from '../../lib/tondo'
import { templatesPath } from '../../lib/tondoTemplates'
import { TemplateSelect } from './TemplateSelect'

/** In hosted mode only the organization switcher can change the active seat. */
export function TemplateWorkspace({ workspaceId }: { workspaceId: string | null }) {
  const t = useT()
  const hosted = useTondo()
  const [spaces, setSpaces] = useState<WorkspaceSummary[]>([])
  useEffect(() => {
    if (hosted) return
    let current = true
    api.listWorkspaces().then(({ workspaces }) => {
      if (current) setSpaces(workspaces)
    }, console.error)
    return () => {
      current = false
    }
  }, [hosted])

  if (hosted) return <span className="max-w-52 truncate text-body text-ink-soft">{hosted.org.name}</span>
  if (!spaces.length && !workspaceId) return null
  return (
    <div className="min-w-0 w-40 max-w-full sm:w-52 max-md:[&_[data-slot=select-trigger]]:h-11">
      <TemplateSelect
        label={t('workspace.workspace')}
        value={workspaceId ? 'ws:' + workspaceId : 'personal'}
        options={[
          { value: 'personal', label: t('templates.personal') },
          ...spaces.map((space) => ({ value: 'ws:' + space.id, label: space.name })),
        ]}
        onChange={(value) => navigate(templatesPath(value === 'personal' ? null : value.slice(3)))}
      />
    </div>
  )
}
