import { useEffect, useMemo, useState } from 'react'
import { canvasPages } from '../../shared/pages'
import { flowStartFrame } from '../../shared/prototype'
import { connect, disconnect } from '../lib/ws'
import { useStore } from '../lib/store'
import { navigate } from '../lib/navigate'
import { presentationSlide, presentationSlides } from '../lib/presentation'
import { PrototypePlayer } from '../components/PrototypePlayer'
import { Button } from '../components/ui/button'
import { AuthCard, AuthCardText, AuthScreen } from '../components/ui/screen'
import { useT } from '@/lib/i18n'

/**
 * /c/<canvasId>/proto[?frame=<id>|?page=<id>] — the prototype player as a
 * page of its own, the link to hand to someone who should click through the
 * flow. It joins the canvas room like the editor (the server's canvas access
 * gate decides who gets in, and frames stay live) but draws no editor chrome.
 * Without a frame it opens on the page's flow start. `guest`: a signed-out
 * visitor, let in only while the canvas is shared by link; refused, App swaps
 * in the sign-in form.
 */
export function PrototypePage({ canvasId, guest = false }: { canvasId: string; guest?: boolean }) {
  const canvas = useStore((s) => s.canvas)
  const notFound = useStore((s) => s.canvasNotFound)
  /* read once: later navigations rewrite ?frame= as the flow moves on */
  const [query] = useState(() => new URLSearchParams(location.search))
  const slideIds = useMemo(() => query.getAll('slide'), [query])
  const frames = canvas?.frames
  const slides = useMemo(() => frames && presentationSlides(query, frames), [query, frames])
  const t = useT()

  useEffect(() => {
    connect(canvasId, guest)
    return () => {
      disconnect()
      useStore.getState().setCanvas(null)
      useStore.getState().setCanvasNotFound(false)
    }
  }, [canvasId, guest])

  if (notFound)
    return (
      <AuthScreen>
        <AuthCard title={t('panels.protoNotFound')} align="center">
          <AuthCardText>{t('panels.protoNotFoundText')}</AuthCardText>
          <Button className="self-center" onClick={() => navigate('/')}>
            {t('panels.protoBackToCanvases')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  if (canvas?.id !== canvasId) return <div className="fixed inset-0 bg-code" aria-busy />

  /* When the last slide disappears the player unmounts. Resume the visit
     in the address bar when slides return, including any intervening Back. */
  const requested = (slides ? new URLSearchParams(location.search) : query).get('frame')
  const start = slides
    ? presentationSlide(slideIds, slides, requested)
    : (canvas.frames.find((f) => f.id === requested) ??
      flowStartFrame(canvas, query.get('page') ?? canvasPages(canvas)[0]!.id))
  if (!start)
    return (
      <AuthScreen>
        <AuthCard title={t(slides ? 'panels.presentationUnavailableTitle' : 'panels.protoNothing')} align="center">
          <AuthCardText>{t(slides ? 'panels.presentationEmpty' : 'panels.protoNothingText')}</AuthCardText>
          <Button className="self-center" onClick={() => navigate(`/c/${canvasId}`)}>
            {t('panels.protoOpenCanvas')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  return <PrototypePlayer startFrameId={start.id} presentation={slides && { ids: slideIds, slides }} syncUrl />
}
