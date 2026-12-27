import { navigate } from '../lib/navigate'
import { ConnectModal } from '../components/ConnectModal'
import { Button } from '../components/ui/button'
import { AuthPanel, AuthViewport } from '../components/auth/AuthLayout'
import { AuthCardText } from '../components/ui/screen'
import { parseVibeSetup } from '../lib/vibeConnection'
import { useT } from '../lib/i18n'

export function DesktopVibeSetup() {
  const t = useT()
  const request = parseVibeSetup(location.search, location.origin)
  if (!request) {
    return (
      <AuthViewport>
        <AuthPanel align="center" title={t('connect.vibeSetupTitle')}>
          <AuthCardText className="-mt-2 text-pretty" role="status">
            {t('connect.vibeSetupBody')}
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
      initialAgent="vibe"
      showAgentStatus={false}
      canvasId={request.canvasId}
      onClose={() => navigate(request.canvasId ? `/c/${request.canvasId}` : '/')}
    />
  )
}
