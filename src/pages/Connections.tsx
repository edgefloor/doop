import { AppRail, railLayout } from '../components/AppRail'
import { ConnectionsDashboard } from '../components/ConnectionsDashboard'
import { Button } from '../components/ui/button'
import { DashContent, DashHeader, DashLayout, DashMain, DashSubtitle, DashTitle } from '../components/ui/dash'
import { ChevronLeftIcon } from '../components/ui/icons'
import { canvasReturnPath } from '../lib/connectionPaths'
import { useT } from '../lib/i18n'
import { navigate } from '../lib/navigate'

export function Connections() {
  const t = useT()
  const back = canvasReturnPath(location.search)
  return (
    <DashLayout className={railLayout}>
      <AppRail active="connections" />
      <DashMain className="[background:var(--paper)]">
        <DashHeader variant="bare">
          <span className="flex-1 md:hidden" />
          {back && (
            <Button variant="ghost" size="bar" onClick={() => navigate(back)}>
              <ChevronLeftIcon size="rail" /> {t('settings.backToCanvas')}
            </Button>
          )}
        </DashHeader>
        <DashContent className="pt-2 md:pt-3">
          <div className="max-w-[1000px]">
            <DashTitle>{t('connections.title')}</DashTitle>
            <DashSubtitle>{t('connections.subtitle')}</DashSubtitle>
            {/* Provider sign-in codes and newly minted keys must stay out of analytics and session replay. */}
            <div className="ph-no-capture">
              <ConnectionsDashboard />
            </div>
          </div>
        </DashContent>
      </DashMain>
    </DashLayout>
  )
}
