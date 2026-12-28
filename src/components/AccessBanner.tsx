import { useState } from 'react'
import { useStore, roleOf } from '../lib/store'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { CommentIcon, XIcon } from './ui/icons'

/** Only speak about the link. The room still grants a guest view access,
 *  and never discloses whether a linked conversation actually exists. */
export function GuestInvitation() {
  const t = useT()
  const access = useStore((s) => s.canvas?.linkAccess)
  if (new URLSearchParams(location.search).get('comment')) return t('canvas.guestThread')
  if (access === 'comment') return t('canvas.guestComment')
  if (access === 'edit') return t('canvas.guestEdit')
  return t('canvas.guestBanner')
}

const bannerClass =
  'pointer-events-auto absolute bottom-3.5 left-1/2 z-30 flex w-max max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2 rounded-panel bg-surface p-1.5 text-body text-ink shadow-pop phone:bottom-[calc(70px+env(safe-area-inset-bottom))]'

export function AccessBanner({
  guest,
  onSignUp,
  onSignIn,
  className,
}: {
  guest: boolean
  onSignUp?: () => void
  onSignIn?: () => void
  className?: string
}) {
  const t = useT()
  const role = useStore(roleOf)
  const reviewing = useStore((s) => !!s.openCommentThreadId || s.tool === 'comment')
  const [dismissed, setDismissed] = useState(false)
  if (reviewing && !dismissed) setDismissed(true)
  if (role === 'edit' || dismissed) return null

  if (guest)
    return (
      <div className={cn(bannerClass, 'pl-3.5', className)}>
        <CommentIcon size="rail" className="shrink-0 text-ink-soft" />
        <span className="min-w-0">
          <GuestInvitation />
        </span>
        <span className="flex flex-none items-center gap-1.5">
          <Button size="sm" variant="primary" data-guest-auth="signin" onClick={onSignIn}>
            {t('auth.signIn')}
          </Button>
          <Button size="sm" variant="bare" data-guest-auth="signup" onClick={onSignUp}>
            {t('auth.signUp')}
          </Button>
        </span>
      </div>
    )

  /* The role badge is always visible. Only offer a shortcut until review begins. */
  if (role !== 'comment') return null
  return (
    <div className={cn(bannerClass, className)}>
      <Button
        size="sm"
        variant="bare"
        className="phone:h-10"
        onClick={() => {
          useStore.getState().setTool('comment')
          setDismissed(true)
        }}
      >
        <CommentIcon size="rail" />
        {t('canvas.addComment')}
      </Button>
      <IconButton
        size="sm"
        className="phone:size-10"
        aria-label={t('canvas.dismissBanner')}
        onClick={() => setDismissed(true)}
      >
        <XIcon size="rail" />
      </IconButton>
    </div>
  )
}
