import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { Frame } from '../../shared/types'
import { canvasPages, framePageId } from '../../shared/pages'
import { opensOverlay, targetsFrame, type Interaction } from '../../shared/prototype'
import { NO_INSETS, type StageInsets } from '../lib/viewFit'
import { screenPx } from '../lib/layoutZoom'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { usePageCanvas } from '../lib/pages'
import { inspectElement, onFrameChange, scanHotspots, type ScannedHotspot } from '../lib/frameBridge'
import { clickLink, finishLink, linkDrop } from '../lib/prototypeDrag'
import { usePrototypeFocus } from '../lib/prototypeFocus'
import { isLayerLocked } from '../lib/layerEdits'
import { layoutBadges, placeNode, type BadgeAnchor, type NodeSpot, type Rect } from '../lib/protoLabels'
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseOverlayIcon,
  ExportIcon,
  FlowStartIcon,
  LayersIcon,
  type IconProps,
} from './ui/icons'
import { useT, type PlainMessageKey, type Translate } from '@/lib/i18n'

/** What a link without a connector says, as Figma's action badges do: a
 *  glyph for the kind of jump, and the place it lands for the tooltip — a
 *  name or URL from the design as `text`, or a word of the editor's own as a
 *  `message` translated on render. A `missing` target wears the failure tint. */
type LinkLabel = { icon: ComponentType<IconProps>; missing?: boolean } & (
  | { text: string }
  | { message: PlainMessageKey }
)

/** A connector-less link's hotspot, waiting for its badge's place. */
type LinkAnchor = BadgeAnchor & {
  icon: ComponentType<IconProps>
  missing: boolean
  key: string
  picked: boolean
}

/* where a hotspot's links leave from: the middle of its right (or left) edge */
function linkStart(from: Rect, toRight = true) {
  return { x: toRight ? from.x + from.width : from.x, y: from.y + from.height / 2 }
}

/* the connector from a hotspot's right (or left) edge into the target frame's
   near side, bent like Figma's prototype noodles; world coordinates */
function connector(from: Rect, to: Rect): { d: string; start: { x: number; y: number } } {
  const toRight = to.x + to.width / 2 >= from.x + from.width / 2
  const start = linkStart(from, toRight)
  const { x: sx, y: sy } = start
  const tx = toRight ? to.x : to.x + to.width
  const ty = to.y + Math.min(80, to.height / 2)
  const bend = Math.max(60, Math.abs(tx - sx) / 3) * (toRight ? 1 : -1)
  return { d: `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`, start }
}

/* the S-bend from a hotspot to its badge or to the pointer */
function curveTo(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const bend = (to.x - from.x) / 2
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`
}

/* the curve from a hotspot further left in a group sharing a badge: one
   cubic noodle, like the connectors, that leaves the node heading up and
   right, peaks at `peak` (above the hotspots between) and comes down into
   the upper part of the badge's left side, just above where the rightmost
   hotspot's curve comes in */
function badgeArc(from: { x: number; y: number }, badge: Rect, peak: number): string {
  const to = { x: badge.x, y: badge.y + badge.height / 3 }
  const span = to.x - from.x
  /* both handles at one height: the curve's middle lands on `peak` */
  const lift = (8 * peak - from.y - to.y) / 6
  return `M ${from.x} ${from.y} C ${from.x + span * 0.2} ${lift}, ${to.x - span * 0.3} ${lift}, ${to.x} ${to.y}`
}

/* Figma's marks in screen px: the action badge's side, its distance from the
   hotspot, how far its middle sits above the hotspot's, the space kept
   between two badges, and the radius of the hollow node links leave from */
const BADGE = 24
const BADGE_GAP = 20
const BADGE_LIFT = 10
const BADGE_SPACE = 4
const NODE = 4.5
/* how far outside the hotspot's right edge the node's middle sits, so it
   clears a label set tight to the box */
const NODE_OFFSET = 6
/* how far above a sharing group the curves from its left hotspots peak, and
   how much higher each further-left one goes */
const ARC_RISE = 10
const ARC_STEP = 6

function worldRect(frame: Frame, rect: Rect): Rect {
  /* clamp into the frame: a hotspot scrolled out of view still anchors on it */
  const x = Math.min(Math.max(rect.x, 0), Math.max(frame.width - 4, 0))
  const y = Math.min(Math.max(rect.y, 0), Math.max(frame.height - 4, 0))
  return {
    x: frame.x + x,
    y: frame.y + y,
    width: Math.max(4, Math.min(rect.width, frame.width - x)),
    height: Math.max(4, Math.min(rect.height, frame.height - y)),
  }
}

/** Which links the stage draws: every one while no frame is in focus, else
 *  only those leaving or entering a frame in focus, as Figma does. */
function showsLink(focus: ReadonlySet<string>, sourceId: string, targetId: string | undefined): boolean {
  return focus.size === 0 || focus.has(sourceId) || (targetId !== undefined && focus.has(targetId))
}

function actionLabel(action: Interaction['action'], t: Translate) {
  if (action === 'overlay') return t('inspector.actionOverlay')
  if (action === 'swap-overlay') return t('inspector.actionSwapOverlay')
  return t('inspector.actionNavigate')
}

const CaptionMargins = createContext(NO_INSETS)

/** Caption the selected link by its source, so even an off-screen destination
 *  is named. The drop candidate has a separate flag next to the pointer.
 *  Only switching sides at a panel edge needs a render during a pan. */
function Destination({
  action,
  name,
  missing,
  x,
  y,
  toLeft,
  frameBottom,
  preview,
}: {
  action: Interaction['action']
  name: string
  missing?: boolean
  x: number
  y: number
  toLeft?: boolean
  frameBottom?: number
  preview?: boolean
}) {
  const t = useT()
  const Icon = missing ? AlertIcon : opensOverlay(action) ? LayersIcon : ArrowRightIcon
  const margins = useContext(CaptionMargins)
  const openWidth = window.innerWidth - margins.left - margins.right
  const room = Math.min(openWidth / 2, 280)
  const flip = useCamera(({ viewport }) => {
    const screenX = x * viewport.zoom + viewport.x - margins.left
    return screenX > (toLeft ? room : openWidth - room)
  })
  // At overview zoom a caption beside the source can cover the next state
  // or its warning badge. Use the gutter under the row when it is nearby.
  const underFrame = useCamera(
    ({ viewport }) =>
      frameBottom !== undefined &&
      (frameBottom - y) * viewport.zoom < 110 &&
      frameBottom * viewport.zoom + viewport.y < window.innerHeight - margins.bottom - 80,
  )
  const below = useCamera(({ viewport }) => y * viewport.zoom + viewport.y < margins.top + 40) || underFrame
  const lift = preview || underFrame ? 10 : 28
  return (
    <div
      className={`pointer-events-none absolute z-[8] flex w-max max-w-[16rem] items-center gap-1.5 rounded-row px-2 py-1 text-label whitespace-nowrap shadow-ring ${preview ? 'bg-brand text-white' : 'bg-surface text-ink'}`}
      style={{
        ...(room < 280 && { maxWidth: Math.max(100, room - 20) }),
        left: x,
        top: underFrame ? frameBottom : y,
        transformOrigin: `${flip ? 'right' : 'left'} ${below ? 'top' : 'bottom'}`,
        transform: `translate(${flip ? '-100%' : '0'}, ${below ? '0' : '-100%'}) scale(calc(1 / var(--zoom, 1))) translate(${flip ? -14 : 14}px, ${below ? lift : -lift}px)`,
      }}
      data-proto-destination={preview ? 'drop' : 'current'}
    >
      <Icon
        size="rail"
        className={preview ? 'shrink-0' : missing ? 'shrink-0 text-accent-ink' : 'shrink-0 text-brand'}
      />
      <span className={`max-xs:sr-only ${preview ? '' : 'text-ink-soft'}`}>{actionLabel(action, t)}</span>
      <bdi className={`truncate font-medium ${missing ? 'text-accent-ink' : ''}`}>
        {name || t('panels.exportUntitled')}
      </bdi>
    </div>
  )
}

/** Prototype mode on the stage: every interaction's connector from its
 *  hotspot to the frame it opens, a flag on the page's flow start, and — on
 *  the picked element — a handle to drag onto a frame to set the click destination. */
export function PrototypeOverlay({ insets, bounds }: { insets: StageInsets; bounds?: StageInsets }) {
  const on = useStore((s) => s.prototypeMode)
  const canvas = usePageCanvas()
  const activePageId = useStore((s) => s.activePageId)
  if (!on || !canvas) return null
  const pageId = activePageId ?? canvasPages(canvas)[0]?.id
  const startFrameId = canvasPages(canvas).find((p) => p.id === pageId)?.startFrameId
  // With docked panels the stage origin already excludes the left and top columns.
  const margins = bounds ? { ...insets, right: bounds.left + bounds.right, bottom: bounds.top + bounds.bottom } : insets
  return (
    <CaptionMargins.Provider value={margins}>
      <Connectors frames={canvas.frames.filter((f) => !f.hidden)} startFrameId={startFrameId} />
    </CaptionMargins.Provider>
  )
}

function Connectors({ frames, startFrameId }: { frames: Frame[]; startFrameId?: string }) {
  const [scans, setScans] = useState<Record<string, ScannedHotspot[]>>({})
  /* the badges and nodes are laid out in JS at their on-screen size (layoutBadges,
     placeNode), which CSS cannot do from --zoom: prototype mode renders this on a zoom */
  const zoom = useCamera((s) => s.viewport.zoom)
  const picked = useStore((s) => s.selectedElement)
  const panel = usePrototypeFocus()
  const preview = panel && panel.frameId === picked?.frameId && panel.selector === picked.selector ? panel : null
  const canEdit = useStore(canEditOpenCanvas)
  const selectedIds = useStore((s) => s.selectedIds)
  const fullCanvas = useStore((s) => s.canvas)
  const t = useT()

  /* the live documents report their hotspots (script-made ones included);
     each re-reads whenever its frame renders */
  const idsKey = frames.map((f) => f.id).join(' ')
  useEffect(() => {
    let live = true
    const read = (id: string) =>
      scanHotspots(id)
        .then((items) => live && setScans((all) => ({ ...all, [id]: items })))
        .catch(console.error)
    const offs = idsKey
      .split(' ')
      .filter(Boolean)
      .map((id) => {
        void read(id)
        return onFrameChange(id, () => void read(id))
      })
    return () => {
      live = false
      offs.forEach((off) => off())
    }
  }, [idsKey])

  const byId = useMemo(() => new Map((fullCanvas?.frames ?? []).map((f) => [f.id, f])), [fullCanvas])
  const onPage = useMemo(() => new Map(frames.map((f) => [f.id, f])), [frames])

  /* the frames whose links show: a picked element's frame, else the selected
     frames; only frames drawn here count, so selecting a hidden frame or a
     shape without hotspots leaves the whole map up */
  const focus = useMemo(() => {
    const ids = picked ? [picked.frameId] : selectedIds
    return new Set(ids.filter((id) => onPage.has(id)))
  }, [selectedIds, picked, onPage])

  const links = useMemo(() => {
    const out: {
      key: string
      frame: Frame
      box: Rect
      interaction: Interaction
      index: number
      name?: string
      path: ReturnType<typeof connector> | null
      label: LinkLabel | null
      picked: boolean
    }[] = []
    for (const frame of frames) {
      for (const [n, spot] of (scans[frame.id] ?? []).entries()) {
        const box = worldRect(frame, spot.rect)
        const isPicked = picked?.frameId === frame.id && picked.selector === spot.selector
        for (const [m, interaction] of spot.interactions.entries()) {
          const link = { key: `${frame.id}:${n}:${m}`, frame, box, interaction, index: m, picked: isPicked }
          if (!showsLink(focus, frame.id, targetsFrame(interaction) ? interaction.target : undefined)) continue
          if (!targetsFrame(interaction)) {
            out.push({ ...link, path: null, label: describe(interaction) })
            continue
          }
          const target = onPage.get(interaction.target)
          if (target) {
            out.push({ ...link, path: connector(box, target), label: null, name: target.name })
            continue
          }
          const elsewhere = byId.get(interaction.target)
          const page =
            elsewhere && fullCanvas
              ? canvasPages(fullCanvas).find((p) => p.id === framePageId(fullCanvas, elsewhere))
              : undefined
          const name = elsewhere
            ? `${elsewhere.name}${page ? ` (${page.name})` : ''}`
            : `${t('panels.protoMissingFrame')} (${interaction.target})`
          const icon = !elsewhere ? AlertIcon : opensOverlay(interaction.action) ? LayersIcon : ArrowRightIcon
          out.push({
            ...link,
            path: null,
            name,
            label: { icon, text: `${actionLabel(interaction.action, t)} · ${name}`, missing: !elsewhere },
          })
        }
      }
    }
    return out
  }, [frames, scans, onPage, byId, fullCanvas, picked, focus, t])

  const selected = links.filter((link) => link.picked)
  const active = preview
    ? selected.find((link) => link.index === preview.index && link.interaction.target === preview.targetId)
    : (selected.find((link) => link.interaction.trigger === 'click') ??
      selected.find((link) => link.name !== undefined))
  const destination = preview ? onPage.get(preview.targetId) : undefined

  /* every hotspot drawn, once each: badges and nodes keep clear of them */
  const spots = useMemo(() => [...new Set(links.map((link) => link.box))], [links])

  /* the links without a connector get Figma's action badge beside their
     hotspot, laid out so no two badges overlap */
  const badges = useMemo(() => {
    const anchors: LinkAnchor[] = []
    for (const link of links) {
      if (!link.label) continue
      anchors.push({
        column: link.frame.id,
        text: 'message' in link.label ? t(link.label.message) : link.label.text,
        box: link.box,
        icon: link.label.icon,
        missing: !!link.label.missing,
        key: link.key,
        picked: link.picked,
      })
    }
    return layoutBadges(anchors, spots, {
      size: BADGE / zoom,
      gap: BADGE_GAP / zoom,
      lift: BADGE_LIFT / zoom,
      space: BADGE_SPACE / zoom,
    })
  }, [links, spots, zoom, t])

  const start = startFrameId ? onPage.get(startFrameId) : undefined
  const sourceFrame = picked ? onPage.get(picked.frameId) : undefined
  const stroke = 1.5 / zoom
  const dotted = `${2 / zoom} ${2 / zoom}`
  const nodeOf = (box: Rect) => placeNode(box, spots, { radius: NODE / zoom, offset: NODE_OFFSET / zoom, stroke })
  const node = (at: NodeSpot, key?: string) => (
    <circle
      key={key}
      cx={at.x}
      cy={at.y}
      r={at.r}
      fill="white"
      stroke="currentColor"
      strokeWidth={stroke}
      data-proto-node=""
    />
  )

  return (
    <>
      <svg
        className="pointer-events-none absolute top-0 left-0 z-[6] overflow-visible text-brand"
        width={1}
        height={1}
        data-prototype-overlay=""
      >
        <defs>
          <marker id="proto-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 9 5 L 0 9 z" fill="currentColor" />
          </marker>
          <marker
            id="proto-overlay-end"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <circle cx="5" cy="5" r="3.5" stroke="currentColor" strokeWidth="1.5" fill="var(--surface)" />
          </marker>
        </defs>
        {destination && <TargetOutline frame={destination} />}
        {links.map((link) => (
          <g key={link.key} opacity={link === active || !picked ? 1 : preview ? 0.32 : 0.55}>
            <rect
              x={link.box.x}
              y={link.box.y}
              width={link.box.width}
              height={link.box.height}
              fill="none"
              stroke="currentColor"
              strokeWidth={1 / zoom}
              strokeDasharray={dotted}
              data-proto-hotspot=""
            />
            {link.path && (
              <path
                d={link.path.d}
                fill="none"
                stroke="currentColor"
                strokeWidth={stroke * (link === active ? 1.6 : 1)}
                strokeDasharray={opensOverlay(link.interaction.action) ? `${6 / zoom} ${4 / zoom}` : undefined}
                markerEnd={opensOverlay(link.interaction.action) ? 'url(#proto-overlay-end)' : 'url(#proto-arrow)'}
                role="img"
                aria-label={`${actionLabel(link.interaction.action, t)} · ${link.name}`}
                data-proto-action={link.interaction.action}
                data-proto-target={link.interaction.target}
                data-proto-active={link === active ? '' : undefined}
                data-proto-connector=""
              />
            )}
            {link.path &&
              /* a connector to the right leaves from the node beside the edge,
                 one to the left from the edge itself */
              node(link.path.start.x > link.box.x ? nodeOf(link.box) : { ...link.path.start, r: NODE / zoom })}
          </g>
        ))}
        {badges.map(({ x, y, anchors }) => {
          const first = anchors[0]!
          const label = first.text
          /* every hotspot sharing the badge has its own node and curve
             into it: the rightmost's a short S-bend, the others' arcs over
             the group (each a little higher than the one to its right), so
             no curve crosses a neighbouring hotspot */
          const lead = anchors.reduce((a, b) => (b.box.x + b.box.width > a.box.x + a.box.width ? b : a))
          const top = Math.min(...anchors.map((a) => a.box.y))
          const size = BADGE / zoom
          const icon = 14 / zoom
          const entry = { x, y: y + size / 2 }
          const byRight = [...anchors].sort((a, b) => b.box.x + b.box.width - (a.box.x + a.box.width))
          return (
            <g
              key={anchors.map((a) => a.key).join(' ')}
              opacity={!picked || anchors.some((a) => a.picked) ? 1 : 0.55}
              className={first.missing ? 'text-accent-ink' : undefined}
              data-proto-label={label}
            >
              {byRight.map((a, rank) => {
                const from = nodeOf(a.box)
                const peak = top - (ARC_RISE + (rank - 1) * ARC_STEP) / zoom
                return (
                  <path
                    key={a.key}
                    d={a === lead ? curveTo(from, entry) : badgeArc(from, { x, y, width: size, height: size }, peak)}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={stroke}
                    data-proto-leader=""
                  />
                )
              })}
              {anchors.map((a) => node(nodeOf(a.box), a.key))}
              {/* like the rest of the overlay, the badge never takes a click: one
                  near it acts on the design beneath, as in Figma */}
              <g role="img" aria-label={label} data-proto-badge="">
                <title>{label}</title>
                <rect x={x} y={y} width={size} height={size} rx={5 / zoom} fill="currentColor" />
                <first.icon
                  x={x + (size - icon) / 2}
                  y={y + (size - icon) / 2}
                  width={icon}
                  height={icon}
                  color="white"
                  strokeWidth={2}
                />
              </g>
            </g>
          )
        })}
      </svg>
      {start && (
        <div
          className="pointer-events-none absolute z-[7] flex origin-bottom-left items-center gap-1 rounded-tag bg-brand px-1.5 py-0.5 text-caption font-medium text-white"
          style={{ left: start.x, top: start.y, transform: `translateY(-100%) translateY(-6px) scale(${1 / zoom})` }}
          data-flow-start={start.id}
        >
          <FlowStartIcon size={12} /> {t('panels.protoStart')}
        </div>
      )}
      {active?.name !== undefined && (
        <Destination
          action={active.interaction.action}
          name={active.name}
          missing={active.label?.missing}
          x={active.path?.start.x ?? active.box.x + active.box.width}
          y={active.box.y + active.box.height / 2}
          toLeft={active.path?.start.x === active.box.x}
          frameBottom={active.frame.y + active.frame.height}
        />
      )}
      {canEdit && sourceFrame && picked && !isLayerLocked(sourceFrame, picked.selector) && (
        <ConnectHandle
          key={`${picked.frameId}:${picked.selector}`}
          frame={sourceFrame}
          selector={picked.selector}
          candidate={active ? undefined : destination}
        />
      )}
    </>
  )
}

function describe(i: Interaction): LinkLabel | null {
  switch (i.action) {
    case 'back':
      return { icon: ArrowLeftIcon, message: 'common.back' }
    case 'close-overlay':
      return { icon: CloseOverlayIcon, message: 'panels.protoCloseOverlay' }
    case 'scroll-to':
      return { icon: ArrowDownIcon, text: i.target ?? '' }
    case 'url':
      return { icon: ExportIcon, text: i.target ?? '' }
    default:
      return null
  }
}

function TargetOutline({ frame }: { frame: Frame }) {
  return (
    <rect
      x={frame.x}
      y={frame.y}
      width={frame.width}
      height={frame.height}
      transform={
        frame.rotation
          ? `rotate(${frame.rotation} ${frame.x + frame.width / 2} ${frame.y + frame.height / 2})`
          : undefined
      }
      fill="currentColor"
      fillOpacity={0.06}
      stroke="currentColor"
      style={{ strokeWidth: screenPx(2) }}
      data-proto-highlight={frame.id}
    />
  )
}

type Drag = { pointerId: number; source: Frame; startX: number; startY: number; point: ReturnType<typeof linkDrop> }

/** Dragging the round handle edits the click that playback will use. Keep the
 *  gesture in a ref so cancellation wins even before React paints again. */
function ConnectHandle({ frame, selector, candidate }: { frame: Frame; selector: string; candidate?: Frame }) {
  const [rect, setRect] = useState<Rect | null>(null)
  const gesture = useRef<Drag | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const { click, blocked } = useMemo(() => clickLink(frame.html, selector), [frame.html, selector])
  const t = useT()

  useEffect(() => {
    function cancel() {
      if (!gesture.current) return
      gesture.current = null
      setDrag(null)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !gesture.current) return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    function onCancel(e: PointerEvent) {
      if (e.pointerId === gesture.current?.pointerId) cancel()
    }
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', cancel)
    }
  }, [])

  useEffect(() => {
    let live = true
    const read = () =>
      inspectElement(frame.id, selector)
        .then((info) => live && setRect(info ? info.rect : null))
        .catch(console.error)
    void read()
    const off = onFrameChange(frame.id, () => void read())
    return () => {
      live = false
      off()
    }
  }, [frame.id, selector, frame.updatedAt])

  if (!rect) return null
  const box = worldRect(frame, rect)
  const hx = box.x + box.width
  const hy = box.y + box.height / 2

  function updateDrag(next: Drag | null) {
    gesture.current = next
    setDrag(next)
  }
  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || gesture.current) return
    e.stopPropagation()
    e.preventDefault()
    if (blocked) return useStore.getState().pushNotice(t(blocked))
    usePrototypeFocus.setState(null, true)
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = {
      pointerId: e.pointerId,
      source: frame,
      startX: e.clientX,
      startY: e.clientY,
      point: linkDrop(frame, e.clientX, e.clientY),
    }
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current
    if (current?.pointerId !== e.pointerId) return
    updateDrag({ ...current, point: linkDrop(frame, e.clientX, e.clientY) })
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current
    if (current?.pointerId !== e.pointerId) return
    e.stopPropagation()
    updateDrag(null)
    // A click in the handle's expanded hit area can be over a neighbouring frame.
    if (Math.hypot(e.clientX - current.startX, e.clientY - current.startY) < 3) return
    finishLink(current.source, selector, current.point, e.clientX, e.clientY)
  }
  function onPointerCancel(e: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointerId === e.pointerId) updateDrag(null)
  }

  const hint = t(blocked ?? 'panels.protoHandle')
  return (
    <>
      {(drag || candidate) && (
        <svg
          className="pointer-events-none absolute top-0 left-0 z-[8] overflow-visible text-brand"
          width={1}
          height={1}
        >
          {drag?.point.over && <TargetOutline frame={drag.point.over} />}
          <path
            d={drag ? curveTo({ x: hx, y: hy }, drag.point) : connector(box, candidate!).d}
            data-proto-preview={candidate?.id}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            style={{ strokeWidth: screenPx(2), strokeDasharray: `${screenPx(2)} ${screenPx(5)}` }}
          />
          {drag && (
            <circle
              cx={drag.point.x}
              cy={drag.point.y}
              fill="currentColor"
              stroke="var(--surface)"
              style={{ r: screenPx(4.5), strokeWidth: screenPx(1.5) }}
            />
          )}
        </svg>
      )}
      {drag?.point.over && (
        <Destination
          action={click?.action ?? 'navigate'}
          name={drag.point.over.name}
          x={drag.point.x}
          y={drag.point.y}
          preview
        />
      )}
      <div
        className={`absolute z-[8] touch-none rounded-full border-2 border-white bg-brand ${blocked ? 'cursor-not-allowed' : 'cursor-crosshair'}`}
        style={{
          left: hx,
          top: hy,
          width: screenPx(14),
          height: screenPx(14),
          borderWidth: screenPx(2),
          transform: 'translate(-50%, -50%)',
        }}
        title={drag ? undefined : hint}
        aria-label={hint}
        data-proto-handle=""
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onLostPointerCapture={onPointerCancel}
      >
        <span className="absolute rounded-full" style={{ inset: screenPx(-8) }} />
      </div>
    </>
  )
}
