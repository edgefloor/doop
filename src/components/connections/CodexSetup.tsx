import { setupBody, setupDialog, setupFooter } from './setupLayout'
import { canAddToCodex } from '../../lib/codexConnection'
import { useT } from '../../lib/i18n'
import { useTondo } from '../../lib/tondo'
import { CodexInstall } from '../CodexInstall'
import { AppIcon } from '../ui/brand-mark'
import { Button } from '../ui/button'
import { CodeBlock } from '../ui/code-block'
import { Disclosure } from '../ui/collapsible'
import { Modal, ModalActions, ModalLede, ModalTitle } from '../ui/modal'
import { Step, Steps } from '../ui/steps'

export function CodexSetup({ onClose }: { onClose: () => void }) {
  const t = useT()
  const hosted = useTondo()
  const mcpUrl = hosted?.config.mcp ?? `${location.origin}/mcp`

  return (
    <Modal size="lg" className={setupDialog()} onClose={onClose}>
      <div className={setupBody}>
        <div className="flex items-start gap-3">
          <AppIcon brand="codex" size={40} />
          <div>
            <ModalTitle>{t('connect.connectAgentTitle', { name: 'Codex' })}</ModalTitle>
            <ModalLede>{t('connections.codexIntro')}</ModalLede>
          </div>
        </div>
        <Steps className="mt-5 gap-4 [&>li]:items-start [&>li+li]:border-t [&>li+li]:border-line-soft [&>li+li]:pt-4 [&>li>span:last-child]:flex-1">
          <Step>
            <h3 className="font-medium">{t('connect.codexAddTitle')}</h3>
            <p className="mt-1 text-body text-ink-soft">{t('connections.addRemote')}</p>
            <CodeBlock className="mt-2" text={mcpUrl} />
            <Disclosure
              defaultOpen={canAddToCodex()}
              className="mt-2 text-body text-ink-soft"
              triggerClassName="min-h-8 font-medium text-ink phone:min-h-11"
              label={t('connections.installOptions')}
            >
              <CodexInstall mcpUrl={mcpUrl} />
              <CodeBlock className="mt-2" text="codex mcp login tondo" />
            </Disclosure>
          </Step>
          <Step>
            <h3 className="font-medium">{t('connect.codexSignInTitle')}</h3>
            <p className="mt-1 text-body text-ink-soft [overflow-wrap:anywhere]">
              {hosted ? t('connections.approveOrg', { name: hosted.org.name }) : t('connections.approve')}
            </p>
          </Step>
          <Step>
            <h3 className="font-medium">{t('connect.firstPrompt')}</h3>
            <p className="mt-1 text-body text-ink-soft">{t('connections.tryPrompt')}</p>
            <CodeBlock className="mt-2 break-normal" text={t('connect.listCanvases')} />
          </Step>
        </Steps>
      </div>
      <ModalActions className={setupFooter}>
        <Button variant="bare" className="phone:min-h-11" onClick={onClose}>
          {t('connections.skip')}
        </Button>
        <Button variant="primary" className="phone:min-h-11" onClick={onClose}>
          {t('connections.checkAccess')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
