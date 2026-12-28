import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onFrameMessage, postToFrame } from '../lib/frameBridge'
import { comparisonFrame } from '../lib/frameComparison'
import { useComposedFrame } from '../lib/frameCompose'
import { FRAME_BOOTSTRAP } from '../lib/frameRuntime'
import { useT } from '../lib/i18n'
import { pressedKey } from '../lib/keys'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY } from '../lib/layoutZoom'
import { frameHtmlReady } from '../lib/pages'
import { useStore } from '../lib/store'
import { useAssetTickets } from '../lib/tondoAssets'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { ArrowRightIcon, PanelsDockedIcon, XIcon } from './ui/icons'
import { Kbd } from './ui/kbd'
import { Modal, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'

const LETTERS = 'ABCD'
type Scale = 0 | 1 | 2
type Point = { x: number; y: number }
const center = { x: 0.5, y: 0.5 }

type ComparisonProps = {
  ids: string[]
  onReveal: (id: string) => void
  onClose: () => void
}

/** Selection order gives each design a letter for this visit. Browsing
 *  changes neither the real selection nor the camera behind the dialog. */
export function FrameComparison({ ids, onClose, onReveal }: ComparisonProps) {
  const t = useT()
  const [solo, setSolo] = useState<number | null>(null)
  const soloAction = useRef<HTMLButtonElement>(null)
  const focusAction = useRef(false)
  useLayoutEffect(() => {
    if (focusAction.current) soloAction.current?.focus({ preventScroll: true })
    focusAction.current = false
  }, [solo])
  const [zoom, setZoom] = useState<Scale>(0)
  const [point, setPoint] = useState(center)
  const opener = useRef<HTMLElement | null>(null)
  const revealing = useRef(false)
  const letters = LETTERS.slice(0, ids.length)

  function scale(next: Scale, at = next ? point : center) {
    setZoom(next)
    setPoint(at)
  }

  return (
    <Modal
      className="flex h-[var(--app-height)] max-h-none max-w-none flex-col overflow-hidden rounded-none bg-canvas p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:max-h-none"
      showClose={false}
      onClose={onClose}
      onOpenAutoFocus={(event) => {
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
        event.preventDefault()
        if (event.target instanceof HTMLElement) event.target.focus()
      }}
      onCloseAutoFocus={(event) => {
        if (revealing.current) event.preventDefault()
        else opener.current?.focus({ preventScroll: true })
      }}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey) return
        const key = pressedKey(event)
        const index = letters.indexOf(key.toUpperCase())
        function switchTo(next: number | null) {
          if (solo === next) return soloAction.current?.focus({ preventScroll: true })
          event.currentTarget.focus()
          focusAction.current = next !== null
          setSolo(next)
        }
        if (zoom && event.shiftKey && key.startsWith('arrow')) {
          const dx = key === 'arrowright' ? 0.1 : key === 'arrowleft' ? -0.1 : 0
          const dy = key === 'arrowdown' ? 0.1 : key === 'arrowup' ? -0.1 : 0
          setPoint({ x: clamp(point.x + dx), y: clamp(point.y + dy) })
        } else if (index >= 0) switchTo(index)
        else if (key === 'arrowright') switchTo(solo === null ? 0 : (solo + 1) % ids.length)
        else if (key === 'arrowleft') switchTo(((solo ?? 0) + ids.length - 1) % ids.length)
        else if (key === '0') switchTo(null)
        else if (key === '=' || key === '+') scale(zoom ? 2 : 1)
        else if (key === '-') scale(zoom === 2 ? 1 : 0)
        else return
        event.preventDefault()
      }}
    >
      <div className="relative flex shrink-0 items-center justify-center px-3 py-3 sm:px-5 [@media(max-height:500px)]:py-1.5">
        <ModalTitle className="absolute left-5 max-sm:sr-only">{t('stage.compareFrames')}</ModalTitle>
        <div className="flex items-center gap-1 rounded-control bg-surface p-1 shadow-ring">
          <IconButton
            aria-label={t('stage.compareAll')}
            aria-keyshortcuts="0"
            aria-pressed={solo === null}
            on={solo === null}
            onClick={() => setSolo(null)}
          >
            <PanelsDockedIcon className="size-4" />
          </IconButton>
          {ids.map((id, i) => (
            <IconButton
              key={id}
              className="font-mono text-body font-medium"
              aria-label={t('stage.compareSolo', { letter: letters[i]! })}
              aria-keyshortcuts={letters[i]}
              aria-pressed={solo === i}
              on={solo === i}
              onClick={() => setSolo(i)}
            >
              {letters[i]}
            </IconButton>
          ))}
        </div>
        <IconButton className="absolute right-3 sm:right-5" aria-label={t('common.close')} onClick={onClose}>
          <XIcon className="size-4" />
        </IconButton>
      </div>
      <div
        className={cn(
          'grid min-h-0 flex-1 auto-rows-fr gap-3 px-3 sm:gap-5 sm:px-5',
          solo === null &&
            (ids.length === 4 ? 'grid-cols-2' : ids.length === 3 ? 'landscape:grid-cols-3' : 'landscape:grid-cols-2'),
        )}
      >
        {ids.map((id, i) => (
          <Pane
            key={id}
            id={id}
            letter={letters[i]!}
            visible={solo === null || solo === i}
            actionRef={solo === i ? soloAction : undefined}
            zoom={zoom}
            point={point}
            pan={setPoint}
            scale={scale}
            reveal={() => {
              if (!comparisonFrame(useStore.getState(), id)) return
              revealing.current = true
              onReveal(id)
            }}
          />
        ))}
      </div>
      <div className="relative flex shrink-0 items-center justify-center gap-3 py-3 sm:py-5 [@media(max-height:500px)]:py-1.5">
        <div className="flex items-center gap-1 rounded-control bg-surface p-1 shadow-ring">
          {([0, 1, 2] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant="bare"
              aria-pressed={value === zoom}
              className="h-8 tabular-nums aria-pressed:bg-paper-deep aria-pressed:text-ink"
              onClick={() => scale(value)}
            >
              {value === 0 ? t('stage.compareFit') : value * 100 + '%'}
            </Button>
          ))}
        </div>
        <span className="absolute left-5 max-w-[35%] text-label text-ink-soft max-lg:hidden">
          {t(zoom ? 'stage.comparePan' : 'stage.compareInspect')}
        </span>
        <span className="absolute right-5 flex items-center gap-1.5 text-label text-ink-soft max-lg:hidden">
          {solo === null ? (
            <>
              <Kbd>←</Kbd>
              <Kbd>→</Kbd>
              {t('stage.compareSwitch')}
            </>
          ) : (
            <>
              <Kbd>0</Kbd>
              {t('stage.compareAll')}
            </>
          )}
        </span>
      </div>
    </Modal>
  )
}

type PaneProps = {
  id: string
  letter: string
  visible: boolean
  zoom: Scale
  point: Point
  scale: (next: Scale, at?: Point) => void
  pan: (point: Point) => void
  actionRef?: React.Ref<HTMLButtonElement>
  reveal: () => void
}

function Pane({ id, letter, visible, zoom, point, scale, pan, actionRef, reveal }: PaneProps) {
  const t = useT()
  const frame = useStore((s) => comparisonFrame(s, id))
  const ready = useStore((s) => !s.streams[id] && frameHtmlReady(s, id))
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const drag = useRef<{ start: Point; origin: Point; moved: boolean } | null>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setSize(entry.contentRect)
    })
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])

  const width = frame?.width ?? 1
  const height = frame?.height ?? 1
  const fit = Math.min(size.width / width, size.height / height, 2)
  const ratio = zoom || fit
  const w = width * ratio
  const h = height * ratio
  const label = t('stage.compareReveal', { letter })

  // The target is a fraction of the artwork, so the same gesture reaches
  // corresponding details on different-sized designs. Never pan past an edge.
  function move(origin: Point, dx: number, dy: number) {
    pan({
      x: panAxis(origin.x, dx, w, size.width),
      y: panAxis(origin.y, dy, h, size.height),
    })
  }
  return (
    <section className={cn('@container flex min-h-0 min-w-0 flex-col gap-2', !visible && 'hidden')}>
      <div className="mx-auto flex w-full min-w-0 items-center gap-2" style={{ maxWidth: Math.max(400, w) }}>
        <span className="grid size-6 shrink-0 place-items-center rounded-tag bg-ink font-mono text-label text-paper">
          {letter}
        </span>
        {frame && (
          <>
            <span className="truncate text-body font-medium" title={frame.name}>
              {frame.name}
            </span>
            <span className="shrink-0 font-mono text-caption text-ink-soft @max-[258px]:hidden">
              {Math.round(width)}×{Math.round(height)}
            </span>
            <Button
              ref={actionRef}
              className="ml-auto h-8 gap-1.5 px-1.5 phone:h-9"
              variant="bare"
              size="sm"
              aria-label={label}
              title={label}
              disabled={!ready}
              onClick={reveal}
            >
              <span className="@max-[322px]:hidden">{label}</span>
              <ArrowRightIcon className="size-3.5" />
            </Button>
          </>
        )}
      </div>
      <div ref={area} className="relative grid min-h-0 flex-1 place-items-center overflow-clip">
        {frame && ready && frame.html ? (
          <div
            className="relative overflow-clip bg-white shadow-ring"
            style={{ width: Math.min(size.width, w), height: Math.min(size.height, h) }}
          >
            <div
              className="pointer-events-none absolute origin-top-left"
              style={{
                transform: `translate(${offset(point.x, w, size.width)}px, ${offset(point.y, h, size.height)}px) scale(${ratio})`,
              }}
            >
              <ComparisonDocument
                html={frame.html}
                width={width}
                height={height}
                title={letter + ' · ' + frame.name}
                density={ratio > 1 ? 2 : 1}
              />
            </div>
            <Pressable
              aria-label={t(zoom ? 'actions.zoomFit' : 'actions.zoomIn') + ' · ' + letter}
              className={cn(
                'absolute inset-0 size-full touch-none',
                zoom ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in',
              )}
              onPointerDown={(e) => {
                if (!zoom || e.button !== 0 || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { origin: point, start: { x: e.clientX, y: e.clientY }, moved: false }
              }}
              onPointerMove={(e) => {
                if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
                const { origin, start } = drag.current
                const dx = start.x - e.clientX
                const dy = start.y - e.clientY
                if (Math.hypot(dx, dy) > 3) drag.current.moved = true
                if (drag.current.moved) move(origin, dx, dy)
              }}
              onWheel={(e) => {
                if (zoom) move(point, e.deltaX, e.deltaY)
              }}
              onClick={(e) => {
                if (e.detail && drag.current?.moved) {
                  drag.current = null
                  return
                }
                if (zoom) return scale(0)
                const rect = e.currentTarget.getBoundingClientRect()
                scale(
                  fit < 1 ? 1 : 2,
                  e.detail
                    ? { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }
                    : center,
                )
              }}
            />
          </div>
        ) : (
          <span role="status" className="text-body text-ink-soft">
            {t(!frame ? 'stage.compareMissing' : ready ? 'panels.layersEmptyFrame' : 'common.loading')}
          </span>
        )}
      </div>
    </section>
  )
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value))
}

function offset(at: number, length: number, available: number) {
  return Math.min(0, Math.max(available - length, available / 2 - at * length))
}

function panAxis(at: number, delta: number, length: number, available: number) {
  if (length <= available || !delta) return at
  return clamp((available / 2 - offset(at, length, available) + delta) / length)
}

/** Use the canvas renderer without registering a second editor for this ID.
 *  Design scripts run inside the sandbox. No edits or commands are accepted. */
const ComparisonDocument = memo(function ComparisonDocument({
  html,
  width,
  height,
  density,
  title,
}: {
  html: string
  width: number
  height: number
  density: number
  title: string
}) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [booted, setBooted] = useState(false)
  const composed = useAssetTickets(useComposedFrame(html).html)
  useLayoutEffect(
    () =>
      onFrameMessage(
        () => iframe.current?.contentWindow,
        (message) => {
          if (message.type === 'tondo:frame-ready') setBooted(true)
        },
      ),
    [],
  )
  useEffect(() => {
    if (booted) postToFrame(iframe.current?.contentWindow, { type: 'tondo:html', html: composed, reqId: 'compare' })
  }, [booted, composed])
  const k = FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY ? density : 1
  return (
    <iframe
      ref={iframe}
      title={title}
      sandbox="allow-scripts"
      tabIndex={-1}
      inert
      className="block origin-top-left border-0"
      srcDoc={FRAME_BOOTSTRAP}
      style={{ width, height, zoom: k, transform: `scale(${1 / k})` }}
    />
  )
})
