import { useEffect, useState } from 'react'
import { firstEditBeside } from '../lib/firstDesign'
import { cn } from '../lib/utils'
import { inspectElement } from '../lib/frameBridge'
import { useT } from '../lib/i18n'
import { navigate } from '../lib/navigate'
import { Button } from './ui/button'
import { ArrowRightIcon, EditIcon } from './ui/icons'

type Point = { x: number; y: number }

/** Alongside the artwork, outside its document. Resolve the real text bounds
 * before the press so even a touch can focus the editor in the same gesture. */
export function FirstEdit({
  frameId,
  welcome,
  onEdit,
}: {
  frameId: string
  welcome: boolean
  onEdit: (point: Point) => void
}) {
  const t = useT()
  const [beside, setBeside] = useState(firstEditBeside)
  useEffect(() => {
    const resize = () => setBeside(firstEditBeside())
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const [point, setPoint] = useState<Point>()
  useEffect(() => {
    let live = true
    void inspectElement(frameId, 'h1').then((heading) => {
      if (!live || !heading?.hasText) return
      const { x, y, width, height } = heading.rect
      setPoint({ x: x + width / 2, y: y + height / 2 })
    })
    return () => {
      live = false
    }
  }, [frameId])

  if (!point) return null
  return (
    <div
      className={cn(
        'absolute flex items-center gap-1 rounded-panel bg-surface p-1 shadow-float',
        beside ? 'top-1/2 left-full origin-left flex-col' : 'top-full left-1/2 origin-top',
      )}
      style={{
        transform: beside
          ? 'translateY(-50%) scale(calc(1 / var(--zoom, 1))) translateX(16px)'
          : 'translateX(-50%) scale(calc(1 / var(--zoom, 1))) translateY(16px)',
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Button variant="primary" size="bar" className="pointer-coarse:h-10 phone:px-2" onClick={() => onEdit(point)}>
        <EditIcon className="phone:hidden" /> {t('home.editHeading')}
      </Button>
      {welcome && (
        <Button
          variant="bare"
          size="bar"
          className="pointer-coarse:h-10 phone:px-2"
          onClick={() => navigate('/?start=design')}
        >
          {t('home.moreDesigns')} <ArrowRightIcon className="phone:hidden" />
        </Button>
      )}
    </div>
  )
}
