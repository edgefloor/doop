import { useState } from 'react'
import { MousePointer2 } from 'lucide-react'
import { useT } from '../lib/i18n'
import { AppIcon } from './ui/brand-mark'
import { Button } from './ui/button'
import { CodeBlock } from './ui/code-block'
import { Disclosure } from './ui/collapsible'

type Workflow = 'codex' | 'mcp' | 'manual'

function savedWorkflow(key: string): Workflow {
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'manual' || saved === 'mcp') return saved
  } catch {
    // Storage is optional.
  }
  return 'codex'
}

export function WorkspaceSetup({ mcp, storageKey }: { mcp: string; storageKey: string }) {
  const t = useT()
  const [workflow, setWorkflow] = useState(() => savedWorkflow(storageKey))
  const choices = [
    { id: 'codex', label: 'Codex', icon: <AppIcon brand="codex" size={20} /> },
    { id: 'mcp', label: t('connect.otherClientName'), icon: <AppIcon brand="mcp" size={20} /> },
    { id: 'manual', label: t('connect.manual'), icon: <MousePointer2 /> },
  ] as const
  return (
    <section>
      <h2>{t('connect.workflow')}</h2>
      <p>{t('connect.chooseLede')}</p>
      <div role="group" aria-label={t('connect.workflow')} className="grid grid-cols-3 gap-2">
        {choices.map(({ id, label, icon }) => (
          <Button
            key={id}
            variant={workflow === id ? 'primary' : 'ghost'}
            aria-pressed={workflow === id}
            className="flex-col gap-2 px-1 py-3 text-center text-label whitespace-normal"
            onClick={() => {
              setWorkflow(id)
              try {
                localStorage.setItem(storageKey, id)
              } catch {
                // Keep the choice for this visit.
              }
            }}
          >
            {icon}
            {label}
          </Button>
        ))}
      </div>
      {workflow === 'manual' ? (
        <p>{t('connect.manualHint')}</p>
      ) : (
        <div key={workflow} className="mt-5">
          <h3 className="text-copy font-semibold">
            {workflow === 'codex' ? t('connect.connectAgentTitle', { name: 'Codex' }) : t('connect.otherClientName')}
          </h3>
          <p>{workflow === 'codex' ? t('connect.codexRemote') : t('connect.mcpLede')}</p>
          <CodeBlock text={mcp} />
          {workflow === 'codex' ? (
            <Disclosure label={t('connect.codexTerminal')} className="mt-3 text-body">
              <CodeBlock text={`codex mcp add tondo --url "${mcp}"`} className="mt-2" />
              <CodeBlock text="codex mcp login tondo" className="mt-2" />
            </Disclosure>
          ) : (
            <p>{t('connect.mcpApproveBody')}</p>
          )}
          <h3 className="mt-5 mb-2 text-copy font-semibold">{t('connect.firstPrompt')}</h3>
          <CodeBlock text={t('connect.listCanvases')} />
          <p className="text-label">{t('connect.usage')}</p>
        </div>
      )}
    </section>
  )
}
