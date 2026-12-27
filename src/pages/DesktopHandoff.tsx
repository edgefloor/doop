import { useEffect, useMemo, useState } from 'react'
import { authClient } from '../lib/auth'
import { desktopAuthDeepLink, parseDesktopHandoffQuery } from '../lib/desktopAuth'
import { AuthPanel, AuthViewport } from '../components/auth/AuthLayout'
import { AuthCardText } from '../components/ui/screen'
import { Button } from '../components/ui/button'
import { Callout } from '../components/ui/callout'
import { useT } from '../lib/i18n'

/* Step 2 of the desktop sign-in (src/lib/desktopAuth.ts): the system browser
   lands here signed in, after the identity provider. Mint a one-time token
   from this session and hand it to the app over the tondo:// scheme. The
   token is single-use and expires within minutes, so the link is safe to
   leave in the browser's history. The challenge travels along unchanged: the
   app only redeems a link that answers the sign-in it started. */
export function DesktopHandoff() {
  const t = useT()
  const request = useMemo(() => parseDesktopHandoffQuery(location.search), [])
  const [link, setLink] = useState<string | null>(null)
  const [mintFailed, setMintFailed] = useState(false)
  const failed = mintFailed || request === null

  useEffect(() => {
    if (!request) return
    authClient.oneTimeToken
      .generate()
      .then((res) => {
        const token = res.data?.token
        if (!token) {
          setMintFailed(true)
          return
        }
        const url = desktopAuthDeepLink(token, request.challenge, request.to)
        setLink(url)
        location.assign(url)
      })
      .catch(() => setMintFailed(true))
  }, [request])

  return (
    <AuthViewport>
      <AuthPanel align="center" title={failed ? t('auth.somethingWentWrongTitle') : t('auth.desktopSignedIn')}>
        {failed ? (
          <Callout tone="error" role="alert">
            {t('auth.desktopHandoffFailed')}
          </Callout>
        ) : (
          <>
            <AuthCardText className="-mt-2 text-pretty" role="status">
              {t('auth.desktopSendingBack')}
            </AuthCardText>
            {link && (
              <Button asChild variant="primary" size="lg" className="mt-1 whitespace-normal">
                <a href={link}>{t('auth.openTondo')}</a>
              </Button>
            )}
          </>
        )}
      </AuthPanel>
    </AuthViewport>
  )
}
