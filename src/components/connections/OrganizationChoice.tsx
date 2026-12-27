import { useT } from '../../lib/i18n'
import { useTondo } from '../../lib/tondo'
import { Button } from '../ui/button'

/** Only the organization page changes the selection. Existing grants keep their own binding. */
export function OrganizationChoice() {
  const hosted = useTondo()
  const t = useT()
  if (!hosted) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 text-body text-ink-soft [overflow-wrap:anywhere]">
      {t('connections.selectedOrg', { name: hosted.org.name })}
      <Button variant="link" size="inline" className="underline phone:min-h-10" asChild>
        <a href="/organization">{t('connections.chooseOrg')}</a>
      </Button>
      <span className="basis-full text-label">{t('connections.orgPolicy')}</span>
    </div>
  )
}
