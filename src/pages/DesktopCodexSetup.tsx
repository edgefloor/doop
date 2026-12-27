import { navigate } from '../lib/navigate'
import { ConnectModal } from '../components/ConnectModal'
import { Button } from '../components/ui/button'
import { AuthPanel, AuthViewport } from '../components/auth/AuthLayout'
import { AuthCardText } from '../components/ui/screen'
import { parseCodexSetup } from '../lib/codexConnection'
import { useT } from '../lib/i18n'

export function DesktopCodexSetup() {
  const t = useT()
  const request = parseCodexSetup(location.search, location.origin)
  if (!request) {
    return (
      <AuthViewport>
        <AuthPanel align="center" title={t('connect.codexSetupTitle')}>
          <AuthCardText className="-mt-2 text-pretty" role="status">
            {t('connect.codexSetupBody')}
          </AuthCardText>
          <Button variant="primary" size="lg" onClick={() => navigate('/')}>
            {t('connect.backToTondo')}
          </Button>
        </AuthPanel>
      </AuthViewport>
    )
  }
  return (
    <ConnectModal
      initialAgent="codex"
      showAgentStatus={false}
      canvasId={request.canvasId}
      onClose={() => navigate(request.canvasId ? `/c/${request.canvasId}` : '/')}
    />
  )
}
