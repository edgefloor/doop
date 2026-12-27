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
        <DashHeader variant="bare" className={back ? undefined : 'md:hidden'}>
          <span className="flex-1 md:hidden" />
          {back && (
            <Button
              variant="ghost"
              size="bar"
              className="h-auto min-h-9 whitespace-normal py-1 pointer-coarse:min-h-11"
              onClick={() => navigate(back)}
            >
              <ChevronLeftIcon size="rail" /> {t('settings.backToCanvas')}
            </Button>
          )}
        </DashHeader>
        <DashContent
          className={back ? 'min-h-0 scroll-py-5 pt-2 md:pt-3' : 'min-h-0 scroll-py-5 pt-2 md:pt-10 lg:pr-10'}
        >
          <div className="mx-auto max-w-[920px] [overflow-wrap:anywhere]">
            <DashTitle className="font-semibold tracking-tight md:text-workspace">{t('connections.title')}</DashTitle>
            <DashSubtitle className="max-w-[62ch] text-copy text-pretty">{t('connections.subtitle')}</DashSubtitle>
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
