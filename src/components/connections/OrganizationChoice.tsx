import { useT } from '../../lib/i18n'
import { useTondo } from '../../lib/tondo'
import { Button } from '../ui/button'

/** Only the organization page changes the selection. Existing grants keep their own binding. */
export function OrganizationChoice() {
  const hosted = useTondo()
  const t = useT()
  if (!hosted) return null
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-sub px-3 py-2.5 text-body text-ink-soft [overflow-wrap:anywhere]">
      <span className="font-medium text-ink">{t('connections.selectedOrg', { name: hosted.org.name })}</span>
      <Button
        variant="link"
        size="inline"
        className="min-h-6 whitespace-normal text-body underline pointer-coarse:min-h-10"
        asChild
      >
        <a href="/organization">{t('connections.chooseOrg')}</a>
      </Button>
      <span className="basis-full text-label">{t('connections.orgPolicy')}</span>
    </div>
  )
}
