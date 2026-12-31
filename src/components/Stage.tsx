import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { selectionBounds } from '../lib/selectionBounds'
import { canEditSelection, pickedSelectors, roleOf, toolAllowed, useStore } from '../lib/store'
import { useCamera, type Viewport } from '../lib/camera'
import { CanvasViews } from '../lib/canvasViews'
import { firstEditInsets, useFirstDesign } from '../lib/firstDesign'
import { editorViews } from '../lib/editorSession'
import { usePaper, type Paper } from '../lib/paper'
import { onViewCommand } from '../lib/viewMenu'
import type { Frame } from '../../shared/types'
import { TONDO_ATTR } from '../../shared/tondoAttrs'
import { currentPageCanvas, usePageCanvas, usePageLoading } from '../lib/pages'
import { sendWs } from '../lib/ws'
import { wheelScrollUnder } from '../lib/wheelScroll'
import { throttle } from '../lib/throttle'
import { FrameFailed, FrameView, HiddenFrameView } from './FrameView'
import { ErrorBoundary } from './ui/error-boundary'
import { CanvasComments } from './CanvasComments'
import { isCanvasComment, type CanvasComment } from '../../shared/comments'
import { elementIdSelector, isElementId } from '../../shared/elementId'
import { resolveFrameLink } from '../lib/elementLink'
import { openExternal } from '../lib/desktop'
import { canvasPages, framePageId } from '../../shared/pages'
import { FlowOverlay } from './FlowOverlay'
import { PrototypeOverlay } from './PrototypeOverlay'
import { PrototypeAnchorPreview } from './PrototypeAnchorPreview'
import { clientIntegrations } from '../integrations'
import { EmptyPageActivity } from './WorkingNow'
import { TondoMark } from './Logo'
import { Cursors } from './Cursors'
import { FollowFrame } from './FollowFrame'
import {
  agentFollowFrame,
  agentFollowInputsChanged,
  agentFollowKey,
  cameraOnCursor,
  cameraToFollow,
  followedAgent,
} from '../lib/follow'
import { MeasureOverlay } from './MeasureOverlay'
import { SnapGuides } from './SnapGuides'
import { GuideLines, Rulers } from './Rulers'
import { useCanvasLayout } from '../hooks/use-mobile'
import { isHandledKey, isMenuTarget, isModalTarget, isTypingTarget, MOD_KEY, pressedKey } from '../lib/keys'
import { cn } from '../lib/utils'
import { commentCursorStyle } from '../lib/commentCursor'
import { hasFrameClip, pasteFrameAtScreen } from '../lib/frameClipboard'
import { hasElementClip, pasteLayersOnCanvas } from '../lib/elementClipboard'
import { MenuHint } from './ui/menu'
import { ContextMenuArea, ContextMenuContent, ContextMenuItem, useContextMenu } from './ui/context-menu'
import { Toolbar, ToolbarButton, ToolbarDivider, ToolbarHighlight } from './ui/toolbar'
import { ZoomControls } from './ZoomControls'
import { Tooltip } from './ui/tooltip'
import { Pressable } from './ui/pressable'
import {
  BoxIcon,
  CircleIcon,
  CodeIcon,
  CommentIcon,
  CursorIcon,
  EditModeIcon,
  FrameIcon,
  HandIcon,
  PrototypeModeIcon,
  TextIcon,
  VectorIcon,
  ZoomInIcon,
} from './ui/icons'
import { TOOLS, isDrawingTool, toolForKey, type Tool } from '../lib/tools'
import { useCanvasDrawing } from './CanvasDrawing'
import { CommentThreadLayer, FrameLabelLayer, FramePopoverLayer } from './FrameLabelLayer'
import { pixelGridLines } from './PixelGrid'
import { visibleFrameZoom } from '../lib/visibleFrameZoom'
import { isCanvasElement } from '../lib/drawing'
import {
  FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY,
  frameDivisor,
  isWebKit,
  overviewDivisor,
  layoutZoomFor,
  MAX_ZOOM,
  MIN_ZOOM,
} from '../lib/layoutZoom'
import { useHoldAnimationsWhileZooming } from '../hooks/use-hold-animations'
import { fitsPlayback, useFrameWindow, type FrameMode } from '../hooks/use-frame-window'
import { editorsFor } from './frame/useFrameEditors'
import { onAgentFrameCreated } from '../lib/frameDelivery'
import { AgentDrafts, useAgentDrafts } from './AgentDrafts'
import { StagePreview, useStagePreviewCache } from './StagePreview'
import { useParkedFrames } from '../hooks/use-parked-frames'
import { useT, type PlainMessageKey } from '../lib/i18n'
import { NO_INSETS, fitBox, fitColumnStart, type StageInsets } from '../lib/viewFit'
import { spaceWouldScroll } from '../lib/spaceScroll'
import { useCameraHover } from './stage/useCameraHover'
import { useStageGestures } from './stage/useStageGestures'

/* The Comment tool's cursor wins over everything under the stage — frames
   included, like the Hand tool's grab — except inside the comment UI itself
   (pins, composer, threads: `data-comment-ui`), which keeps its own cursors. */
const COMMENT_CURSOR = 'cursor-comment! [&_:not([data-comment-ui]_*)]:cursor-comment!'
/* the Zoom tool's magnifier, forced over the frames the same way */
const ZOOM_CURSOR = {
  in: 'cursor-zoom-in! [&_:not([data-comment-ui]_*)]:cursor-zoom-in!',
  out: 'cursor-zoom-out! [&_:not([data-comment-ui]_*)]:cursor-zoom-out!',
} as const
/* The Path tool's pen, forced over the frames the same way; the badge follows
   what a press would do (src/styles.css draws them) */
const PEN_CURSOR = {
  pen: 'cursor-pen! [&_:not([data-comment-ui]_*)]:cursor-pen!',
  'pen-close': 'cursor-pen-close! [&_:not([data-comment-ui]_*)]:cursor-pen-close!',
  'pen-anchor': 'cursor-pen-anchor! [&_:not([data-comment-ui]_*)]:cursor-pen-anchor!',
} as const

/* Chromium leaves k at 1 and sharpens each visible iframe independently.
   Elsewhere the world takes the settled camera zoom k, and its
   transform carries only what the camera has moved since. WebKit rasterizes a
   composited layer at its CSS size and stretches it under a scale transform,
   so a world scaled by its transform alone went soft in the desktop app past
   100%. The element's own zoom also scales its translate, hence the /k. */
function worldTransform(vp: Viewport, k: number): string {
  return `translate(${vp.x / k}px, ${vp.y / k}px) scale(${vp.zoom / k})`
}

/* The pixel grid, as Figma draws it zoomed in: a hairline on every design-px
   boundary. Below PIXEL_GRID_FROM the cells are too small to read as anything
   but a tint, so it fades in from there and is fully on at PIXEL_GRID_FULL. */
const PIXEL_GRID_FROM = 3
const PIXEL_GRID_FULL = 5

function pixelGridOpacity(zoom: number): number {
  return Math.min(1, Math.max(0, (zoom - PIXEL_GRID_FROM) / (PIXEL_GRID_FULL - PIXEL_GRID_FROM)))
}

/** The canvas-pinned root comment a ?comment= link names, if it is loaded. */
function linkedCanvasComment(id: string | null): CanvasComment | null {
  if (!id) return null
  const c = useStore.getState().comments.find((x) => x.id === id)
  return c && isCanvasComment(c) && !c.parentId ? c : null
}

/* controls that space presses natively */
const PRESSABLE = 'button, [role="button"], [role="switch"], [role="checkbox"], [role="tab"]'

/* A press on the canvas cancels its pointerdown (picks, drags), and with it
   the browser's move of focus: a field outside the stage (a Design panel
   value, a layer being renamed) would keep its draft and its caret while the
   selection moves on under it. Blurring it before anything on the canvas runs
   saves the draft to what it was typed for, as leaving the field does. Focus
   inside the stage (a frame being edited, a comment composer) is the stage's. */
function leaveOutsideField(e: React.PointerEvent<HTMLElement>) {
  const field = document.activeElement
  if (e.button !== 0 || !e.isPrimary || !(field instanceof HTMLElement)) return
  if (!e.currentTarget.contains(field)) field.blur()
}

/* zoom to an absolute level pivoting on the view center — the world point in
   the middle of the stage stays in the middle */
function zoomCentered(el: HTMLElement, next: number) {
  const cx = el.clientWidth / 2
  const cy = el.clientHeight / 2
  const vp = useCamera.getState().viewport
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
  const scale = zoom / vp.zoom
  useStore.getState().setViewport({
    x: cx - (cx - vp.x) * scale,
    y: cy - (cy - vp.y) * scale,
    zoom,
  })
}

const TOOL_ICONS: Record<Tool, React.ReactNode> = {
  select: <CursorIcon />,
  hand: <HandIcon />,
  inspect: <CodeIcon />,
  zoom: <ZoomInIcon />,
  comment: <CommentIcon />,
  rectangle: <BoxIcon />,
  circle: <CircleIcon />,
  path: <VectorIcon />,
  text: <TextIcon />,
  frame: <FrameIcon />,
}

const sendCursor = throttle((x: number, y: number) => sendWs({ type: 'cursor', x, y }), 50)
/* the camera is shared so others can follow it — same cadence as the cursor */
const sendViewport = throttle(
  (vp: { x: number; y: number; zoom: number }, el: HTMLElement) =>
    sendWs({
      type: 'viewport',
      viewport: {
        ...vp,
        pageId: useStore.getState().activePageId ?? undefined,
        width: el.clientWidth,
        height: el.clientHeight,
      },
    }),
  50,
)

/** The stage's own paint when the page has a color. */
function paperStyle(paper: Paper): CSSProperties {
  return paper.background ? { background: paper.background } : {}
}

/** A slow join can run straight into a wait for the first page. Keep one
 *  delay and one label until the stage has something it can show. */
function StageLoading({ opening, area }: { opening: boolean; area: StageInsets }) {
  const t = useT()
  const [loadingCanvas] = useState(opening)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 200)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible) return null
  const label = loadingCanvas ? t('stage.canvasLoading') : t('stage.pageLoading')
  return (
    <div className="pointer-events-none absolute grid place-items-center" style={area}>
      <div
        role="status"
        data-page-loading
        className="flex flex-col items-center gap-[7px] rounded-control bg-canvas px-3 py-2 text-body text-ink-soft motion-safe:animate-[fade-in_140ms_ease-out]"
      >
        {/* The menu's 14px mark plus a pixel of headroom for the dot's hop. */}
        <TondoMark animated size={15} className="block" />
        {/* Reveal the dots without moving the label or changing the live region's text. */}
        <span className="whitespace-nowrap">
          {label.replace(/…$/, '')}
          <span className="inline-block motion-safe:animate-[loading-dots_1.2s_steps(3,jump-start)_infinite]">…</span>
        </span>
      </div>
    </div>
  )
}

export function Stage({
  onAddFrame,
  insets = NO_INSETS,
  bounds,
  docked = false,
  panelShortcuts,
  mobileShortcuts,
  toolsAlongBottom = false,
  hideTools = false,
}: {
  onAddFrame: () => void
  /** px the top bar, floating panels and islands cover at each of the
   *  stage's edges — fits centre in what is left, and there is no room
   *  under them for a comment composer */
  insets?: StageInsets
  /** where the stage sits inside the page when it is not the whole of it:
   *  docked panels leave it the gap between their columns */
  bounds?: StageInsets
  /** the panels are docked, so the tool rail is a full-height column too */
  docked?: boolean
  /** The collapsed panel's three shortcuts share the desktop tool column. */
  panelShortcuts?: React.ReactNode
  /** On touch layouts the panel shortcuts share a row with zoom. */
  mobileShortcuts?: React.ReactNode
  toolsAlongBottom?: boolean
  hideTools?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const isPhone = useCanvasLayout() === 'phone'
  const chatCoversStage = useStore((s) => isPhone && s.agentsOpen)
  // Desktop margins would take nearly half the width of a small phone.
  const fitPadding = isPhone ? 24 : undefined
  /* read by the fit callbacks, which outlive a render */
  const insetsRef = useRef(insets)
  /* a fit that opens a panel (a frame link opens the Inspector) runs once
     more when that panel arrives, so the panel can't cover it: floating, it
     changes the insets; docked, it narrows the stage itself */
  const refitRef = useRef<(() => void) | null>(null)
  // The camera store replaces its viewport on each move. Only track the
  // whole-page fit while it is still the exact view we last produced.
  const pageFit = useRef<{ viewport: Viewport; mode: 'entry' | 'all'; empty?: boolean; fittedFrameId?: string } | null>(
    null,
  )
  const stageSizeRef = useRef({ width: 0, height: 0 })
  const windowWidth = useRef(0)
  /* the camera that fits a world box into the open part of the stage */
  const fitView = useCallback(
    (
      el: HTMLElement,
      box: { x: number; y: number; width: number; height: number },
      maxZoom: number,
      insets = insetsRef.current,
    ) =>
      fitBox(
        box,
        { width: el.clientWidth, height: el.clientHeight },
        insets,
        {
          min: MIN_ZOOM,
          max: Math.min(MAX_ZOOM, maxZoom),
        },
        fitPadding,
      ),
    [fitPadding],
  )
  const drawing = useCanvasDrawing(ref)
  const worldRef = useRef<HTMLDivElement>(null)
  /* where offscreen iframes wait, out of the camera's way */
  const parkRef = useRef<HTMLDivElement>(null)
  const pixelGridRef = useRef<HTMLDivElement>(null)
  const [labelLayer, setLabelLayer] = useState<HTMLDivElement | null>(null)
  /* the same element for the camera writes, which run outside React */
  const labelLayerRef = useRef<HTMLDivElement | null>(null)
  const bindLabelLayer = useCallback((el: HTMLDivElement | null) => {
    labelLayerRef.current = el
    setLabelLayer(el)
  }, [])
  const [threadLayer, setThreadLayer] = useState<HTMLDivElement | null>(null)
  const [popoverLayer, setPopoverLayer] = useState<HTMLDivElement | null>(null)
  const zoomLabelRef = useRef<HTMLSpanElement>(null)
  const setViewport = useStore((s) => s.setViewport)
  /* the page's frames are read by FrameStack, which draws them: a drag
     redraws the frames, not the Stage */
  const canvasId = useStore((s) => s.canvas?.id)
  const activePageId = useStore((s) => s.activePageId)
  /* the page's frames are on their way from the room: it is fitted once they are here */
  const pageLoading = usePageLoading()
  /* a page with a color of its own paints the stage */
  const paper = usePaper()
  const select = useStore((s) => s.select)
  const panMode = useStore((s) => s.panMode)
  const showCursors = useStore((s) => s.viewOptions.cursors)
  /* ⌘. — the tool pill and the zoom pill go with the rest of the chrome */
  const uiHidden = useStore((s) => s.uiHidden)
  /* ⇧R — phones have no room for rulers (nor a keyboard to ask for them) */
  const showRulers = useStore((s) => s.rulers) && !uiHidden && !isPhone
  const tool = useStore((s) => s.tool)
  /* view links get Select, Inspect and Hand, comment links add the Comment tool */
  const role = useStore(roleOf)
  const canComment = toolAllowed('comment', role)
  const readOnly = !useStore(canEditSelection)
  const t = useT()
  const setTool = useStore((s) => s.setTool)
  /* Z held down: the tool to go back to on release */
  const zoomHeld = useRef<{ previous: Tool } | null>(null)
  // Inspect stays active under a temporary zoom. Switching tools would
  // enable edits and replace the measurements with editable properties.
  const [inspectZoom, setInspectZoom] = useState(false)
  const zooming = tool === 'zoom' || (tool === 'inspect' && inspectZoom)
  const [altHeld, setAltHeld] = useState(false)
  const { panning, marquee, composeAt, dismissCompose, onPointerDown, toWorld } = useStageGestures(
    ref,
    insetsRef,
    MIN_ZOOM,
    zooming,
  )
  /* where the background menu opened, so Paste drops the frame there */
  const bgAt = useRef({ x: 0, y: 0 })
  /* the world's layout zoom (see worldTransform) — caught up with the camera
     only once the zoom settles, and never below 1, where scaling down a 1×
     raster stays sharp and nothing needs a relayout; the ref serves the
     per-frame viewport writes */
  const [layoutZoom, setLayoutZoom] = useState(1)
  const [overview, setOverview] = useState(1)
  const layoutZoomRef = useRef(1)
  const pageCameras = useMemo(() => (canvasId && editorViews(canvasId)) || new CanvasViews(), [canvasId])
  const cameraPage = useRef<string | null>(null)
  const deepLinkHandled = useRef(false)
  const [linkSearch, setLinkSearch] = useState(location.search)

  useEffect(() => {
    function onPop() {
      deepLinkHandled.current = false
      setLinkSearch(location.search)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const frameZoom = useMemo(() => visibleFrameZoom(), [])
  const settleTimer = useRef(0)
  const scheduleZoom = useCallback(() => {
    const zoom = useCamera.getState().viewport.zoom
    if (FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY) {
      if (ref.current && worldRef.current) frameZoom.schedule(ref.current, worldRef.current, zoom, 'camera')
      return
    }
    window.clearTimeout(settleTimer.current)
    settleTimer.current = window.setTimeout(() => {
      setLayoutZoom(layoutZoomFor(zoom, MAX_ZOOM))
      if (isWebKit()) setOverview(overviewDivisor(zoom))
    }, 250)
  }, [frameZoom])
  const refreshZoom = useCallback(() => {
    if (FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY && ref.current && worldRef.current) {
      frameZoom.schedule(ref.current, worldRef.current, useCamera.getState().viewport.zoom, 'frames')
    }
  }, [frameZoom])

  /* Viewport → DOM without React: no component subscribes to the viewport, so
     pan/zoom never renders anything. A camera subscription writes the world
     transform, the pixel grid, the --zoom variable (which counter-scales
     labels/pins/cursors from CSS), and the zoom pill's % directly. */
  useLayoutEffect(() => {
    let enteringPage = true
    let appliedZoom = 0
    function apply(vp: { x: number; y: number; zoom: number }) {
      const world = worldRef.current
      const stage = ref.current
      if (!world || !stage) return
      world.style.transform = worldTransform(vp, layoutZoomRef.current)
      /* a custom property inherits into every frame's chrome, so writing one
         on the stage restyles all of it: --zoom only when a zoom changed it */
      if (vp.zoom !== appliedZoom) {
        stage.style.setProperty('--zoom', String(vp.zoom))
        appliedZoom = vp.zoom
      }
      /* the camera's offset changes on every pan step, so it goes on the one
         layer that reads it (FrameLabelLayer, chrome drawn in screen px) and
         not on the stage, over the frames */
      labelLayerRef.current?.style.setProperty('--vx', `${vp.x}px`)
      labelLayerRef.current?.style.setProperty('--vy', `${vp.y}px`)
      const pixels = pixelGridRef.current
      if (pixels) {
        const opacity = useStore.getState().viewOptions.pixelGrid ? pixelGridOpacity(vp.zoom) : 0
        pixels.hidden = opacity === 0
        pixels.style.opacity = String(opacity)
        /* the frames' own grids read the same fade */
        stage.style.setProperty('--pixel-grid', String(opacity))
        pixels.style.backgroundSize = `${vp.zoom}px ${vp.zoom}px`
        const px = (((vp.x % vp.zoom) + vp.zoom) % vp.zoom) - vp.zoom
        const py = (((vp.y % vp.zoom) + vp.zoom) % vp.zoom) - vp.zoom
        pixels.style.transform = `translate(${px}px, ${py}px)`
      }
      /* only on a change: rewriting the text replaces its node on every pan
         tick, and a node inserted anywhere re-runs `body:has(…)` rules */
      const zoomText = `${Math.round(vp.zoom * 100)}%`
      if (zoomLabelRef.current && zoomLabelRef.current.textContent !== zoomText)
        zoomLabelRef.current.textContent = zoomText
    }
    apply(useCamera.getState().viewport)
    /* Keep storage off the gesture path. Leaving the page, closing the tab or
       starting a follow can happen before the last move has settled. */
    let pendingSave = 0
    const stage = ref.current
    function save(state = useStore.getState()) {
      window.clearTimeout(pendingSave)
      const page = state.activePageId
      if (!stage || !page || page !== cameraPage.current || state.following || state.canvas?.id !== canvasId) return
      const { source, viewport } = useCamera.getState()
      if (source !== 'local') return
      pageCameras.save(
        page,
        viewport,
        { width: stage.clientWidth, height: stage.clientHeight },
        pageFit.current?.viewport === viewport ? pageFit.current.fittedFrameId : undefined,
      )
    }
    const flush = () => save()
    const onVisibility = () => {
      if (document.hidden) flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    const unsub = useStore.subscribe((s, prev) => {
      const sameCanvas = s.canvas?.id === prev.canvas?.id
      /* The outgoing camera is still in the store until setActivePage returns. */
      if (!sameCanvas || s.activePageId !== prev.activePageId || (s.following && !prev.following)) save(prev)
      if (!sameCanvas || s.activePageId !== prev.activePageId) {
        enteringPage = true
        cameraPage.current = null
        refitRef.current = null
        pageFit.current = null
      }
      /* a (re)connect needs the camera announced afresh — the server only
         knows what this socket has sent */
      const vp = useCamera.getState().viewport
      if (s.connected && !prev.connected && ref.current) sendViewport(vp, ref.current)
      if (s.viewOptions.pixelGrid !== prev.viewOptions.pixelGrid) apply(vp)
    })
    const unsubCamera = useCamera.subscribe(({ viewport, source }, { viewport: previous }) => {
      // Allocate the first layers at the entry zoom. Waiting for the gesture
      // debounce here would paint a full-resolution board first.
      if (enteringPage && source !== 'reset') {
        enteringPage = false
        if (isWebKit()) setOverview(overviewDivisor(viewport.zoom))
      }
      apply(viewport)
      if (ref.current) sendViewport(viewport, ref.current)
      // More wheel ticks at the zoom limit do not move the camera.
      if (viewport.zoom !== previous.zoom || viewport.x !== previous.x || viewport.y !== previous.y) scheduleZoom()
      window.clearTimeout(pendingSave)
      if (source === 'local') pendingSave = window.setTimeout(flush, 300)
    })
    return () => {
      flush()
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      unsub()
      unsubCamera()
      window.clearTimeout(settleTimer.current)
      frameZoom.cancel()
    }
  }, [frameZoom, scheduleZoom, canvasId, pageCameras])

  useCameraHover(ref)
  useHoldAnimationsWhileZooming()
  const framesDrawn = useParkedFrames(ref, worldRef, parkRef, refreshZoom)

  /* a new layout zoom lands in the same commit as the frames' counter-zoom
     (FrameView), so no paint sees one without the other */
  useLayoutEffect(() => {
    layoutZoomRef.current = layoutZoom
    const world = worldRef.current
    if (!world) return
    /* a new zoom recomputes every length inside the world: anything with a
       transition (a peer's cursor glides between positions) would animate
       from its old-zoom value while the world itself snaps, so it jumped
       off its spot and slid back. Transitions are off for this one change. */
    world.dataset.rezoom = ''
    world.style.zoom = String(layoutZoom)
    world.style.transform = worldTransform(useCamera.getState().viewport, layoutZoom)
    void world.offsetWidth
    delete world.dataset.rezoom
  }, [layoutZoom])

  /* The request stays in the store. Only a new request moves the camera.
     Search and selection settle immediately, other destinations glide into view. */
  const flyTo = useStore((s) => s.flyTo)
  useEffect(() => {
    const state = useStore.getState()
    if (!flyTo || state.flyTo !== flyTo) return
    const el = ref.current
    if (!el) return
    const from = useCamera.getState().viewport
    if ('view' in flyTo) {
      if (state.activePageId !== flyTo.pageId) return
      cameraPage.current = flyTo.pageId
      setViewport(flyTo.view)
      return
    }
    let target: Viewport
    if ('point' in flyTo) {
      cameraPage.current = state.activePageId
      target = {
        x: el.clientWidth / 2 - flyTo.point.x * from.zoom,
        y: el.clientHeight / 2 - flyTo.point.y * from.zoom,
        zoom: from.zoom,
      }
    } else {
      const frame = state.canvas?.frames.find((f) => f.id === flyTo.frameId)
      if (!frame || (flyTo.focus && state.selectedId !== frame.id)) return
      // Keep a page arriving in the background from fitting over this jump.
      cameraPage.current = state.activePageId
      target = fitView(el, frame, 1)
      if (flyTo.focus) {
        if (state.selectedElement?.frameId !== frame.id) {
          setViewport(target)
          return
        }
        const maxZoom = flyTo.focus === 'selection' ? MAX_ZOOM : Math.max(1.25, from.zoom)
        void selectionBounds(frame, pickedSelectors(state)).then((box) => {
          // A newer step, a changed frame or a manual pan wins over a late measurement.
          const live = useStore.getState()
          if (
            ref.current !== el ||
            live.flyTo !== flyTo ||
            live.selectedElement !== state.selectedElement ||
            live.selectedElements !== state.selectedElements ||
            useCamera.getState().viewport !== from ||
            live.canvas?.frames.find((f) => f.id === frame.id) !== frame
          )
            return
          setViewport(box ? fitView(el, box, maxZoom) : target)
        })
        return
      }
    }
    const start = performance.now()
    const DURATION = 700
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    let last = from
    let raf = requestAnimationFrame(function step(now: number) {
      if (useStore.getState().flyTo !== flyTo || useCamera.getState().viewport !== last) return
      const k = ease(Math.min(1, (now - start) / DURATION))
      setViewport({
        x: from.x + (target.x - from.x) * k,
        y: from.y + (target.y - from.y) * k,
        zoom: from.zoom + (target.zoom - from.zoom) * k,
      })
      last = useCamera.getState().viewport
      if (now - start < DURATION) raf = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(raf)
  }, [flyTo]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* center one frame in the viewport and select it (shared frame links) */
  const focusFrame = useCallback(
    (f: Frame, selector: string | null) => {
      const el = ref.current
      if (!el) return
      select(f.id)
      cameraPage.current = useStore.getState().activePageId
      const fit = () => setViewport(fitView(el, f, 1))
      fit()
      refitRef.current = fit
      const s = useStore.getState()
      s.pickElement(null)
      if (selector) {
        /* FrameView resolves this in the ready iframe: scripts can add or
           remove elements that differ from the saved HTML. */
        s.setTool('select')
        s.setInspectorOpen(false)
        s.pickElement({ frameId: f.id, selector })
      } else {
        // The phone inspector is a modal sheet. Leave the linked design
        // visible until its recipient taps the frame name.
        s.setInspectorOpen(!isPhone)
      }
    },
    [setViewport, select, fitView, isPhone],
  )

  const followFrameLink = useCallback(
    (source: Frame, href: string) => {
      const { canvas, activePageId } = useStore.getState()
      if (!canvas || source.canvasId !== canvas.id || framePageId(canvas, source) !== activePageId) return
      const target = resolveFrameLink(canvas, href)
      if (!target) return
      if (target.kind === 'web') {
        /* the desktop shell hands it to the system browser (its webview drops
           popups); a browser opens a tab with no way back to this page */
        if (openExternal(target.url)) return
        /* mail and phone links go to the app the system has for them: a new
           tab would stay behind empty */
        if (/^(mailto|tel):/i.test(target.url)) window.location.href = target.url
        else window.open(target.url, '_blank', 'noopener,noreferrer')
        return
      }
      if (target.kind === 'anchor') return // the frame scrolls itself (FrameView)
      if (target.kind === 'page') {
        /* as a pick in the Pages panel: the Stage fits the page it opens */
        useStore.getState().setActivePage(target.pageId)
        return
      }
      focusFrame(target.frame, isElementId(target.element) ? elementIdSelector(target.element) : null)
    },
    [focusFrame],
  )

  /* centre a canvas comment's pin at 100% on its page and open its thread
     (the link in a comment email) */
  const focusPoint = useCallback(
    (c: CanvasComment) => {
      const el = ref.current
      if (!el) return
      const s = useStore.getState()
      s.setActivePage(c.pageId)
      cameraPage.current = c.pageId
      setViewport({ x: el.clientWidth / 2 - c.x, y: el.clientHeight / 2 - c.y, zoom: 1 })
      s.setOpenCommentThread(c.id)
    },
    [setViewport],
  )

  /* fit a set of frames (with their name labels above) into the open part
     of the view; an empty set resets to the origin at 100% */
  const fitFrames = useCallback(
    (
      frames: (Pick<Frame, 'x' | 'y' | 'width' | 'height'> & { id?: string })[],
      mode: 'entry' | 'all' | 'selection',
    ) => {
      const entering = mode === 'entry'
      const el = ref.current
      if (!el) return
      if (!frames.length) {
        const { left, top } = insetsRef.current
        const viewport = { x: left + 80, y: top + 80, zoom: 1 }
        pageFit.current = mode === 'entry' ? { viewport, mode, empty: true } : null
        setViewport(viewport)
        return
      }
      // Entry can race the first create, or happen during a reconnect.
      // Include the remaining planned siblings in the same initial fit.
      const first = frames[0]!
      if (entering && frames.length === 1 && first.id) {
        const { presences, activePageId } = useStore.getState()
        const owner = Object.values(presences).find((p) => p.kind === 'agent' && p.draftFrameIds?.includes(first.id!))
        const remaining = owner?.upcomingFrames?.filter(
          (b) => b.pageId === activePageId && (b.x !== first.x || b.y !== first.y),
        )
        if (remaining?.length) frames = [first, ...remaining]
      }
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let columnLeft = -Infinity
      let columnRight = Infinity
      for (const f of frames) {
        const right = f.x + f.width
        minX = Math.min(minX, f.x)
        minY = Math.min(minY, f.y - 30)
        maxX = Math.max(maxX, right)
        maxY = Math.max(maxY, f.y + f.height)
        if (entering) {
          columnLeft = Math.max(columnLeft, f.x)
          columnRight = Math.min(columnRight, right)
        }
      }
      const box = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
      const start =
        entering && columnLeft < columnRight
          ? fitColumnStart(
              box,
              { width: el.clientWidth, height: el.clientHeight },
              insetsRef.current,
              {
                min: MIN_ZOOM,
                max: 1,
              },
              fitPadding,
            )
          : null
      const insets = firstEditInsets(insetsRef.current, frames.length === 1 ? frames[0]?.id : undefined)
      const viewport = start ?? fitView(el, box, 1.25, insets)
      pageFit.current =
        mode === 'selection'
          ? null
          : {
              viewport,
              mode,
              fittedFrameId: frames.length === 1 && box.height <= box.width * 2 ? frames[0]?.id : undefined,
            }
      setViewport(viewport)
    },
    [setViewport, fitView, fitPadding],
  )

  // The initial empty-page camera has no document to fit. Finish that fit
  // once, when an agent actually creates the first frame. Never chase the
  // growing plan, override a saved view or interrupt a user's camera move.
  useLayoutEffect(
    () =>
      onAgentFrameCreated((frame) => {
        // Onboarding arms the first-edit controls before fitting its demo.
        // Moving the camera here would count as a manual pan there.
        if (frame.demo) return
        const entry = pageFit.current
        if (!entry?.empty || entry.viewport !== useCamera.getState().viewport || frame.hidden) return
        const state = useStore.getState()
        if (state.following || state.followedAgent || currentPageCanvas()?.frames.length) return
        fitFrames([frame], 'entry')
      }),
    [fitFrames],
  )

  const fit = useCallback(() => {
    const c = currentPageCanvas()
    if (c) fitFrames(c.frames, 'all')
  }, [fitFrames])

  /* Fit the picked layers when inside a frame, otherwise the selected frames. */
  const fitSelection = useCallback(() => {
    const { selectedIds, selectedElement, requestFlyTo } = useStore.getState()
    if (selectedElement) return requestFlyTo(selectedElement.frameId, 'selection')
    const frames = currentPageCanvas()?.frames.filter((f) => selectedIds.includes(f.id)) ?? []
    if (frames.length) fitFrames(frames, 'selection')
  }, [fitFrames])

  /* Layout effects catch panel changes before paint. The observer also sees
     window resizes that do not cross a React layout breakpoint. */
  const syncStageSize = useEffectEvent(() => {
    const el = ref.current
    const previous = stageSizeRef.current
    const windowResized = windowWidth.current !== window.innerWidth
    windowWidth.current = window.innerWidth
    const size = { width: el?.clientWidth ?? 0, height: el?.clientHeight ?? 0 }
    const resized =
      size.width !== previous.width ||
      insets.left !== insetsRef.current.left ||
      insets.right !== insetsRef.current.right
    const changed =
      (Object.keys(insets) as (keyof StageInsets)[]).some((k) => insets[k] !== insetsRef.current[k]) ||
      size.width !== previous.width ||
      size.height !== previous.height
    insetsRef.current = insets
    stageSizeRef.current = size
    const refit = refitRef.current
    refitRef.current = null
    if (refit && changed) refit()
    else if (resized) {
      const state = useStore.getState()
      if (state.following || state.followedAgent || !state.activePageId || state.activePageId !== cameraPage.current)
        return
      const { viewport, source } = useCamera.getState()
      if (pageFit.current?.viewport === viewport) {
        const page = currentPageCanvas()
        if (page?.frames.length) fitFrames(page.frames, pageFit.current.mode)
      } else if (windowResized && previous.width && size.width && size.width !== previous.width && source === 'local') {
        /* Preserve the world point at the centre, as when reopening. A panel
           toggle or a keyboard changing height alone must not pan the canvas. */
        setViewport({
          x: viewport.x + (size.width - previous.width) / 2,
          y: viewport.y + (size.height - previous.height) / 2,
          zoom: viewport.zoom,
        })
      }
    }
  })
  useLayoutEffect(() => {
    syncStageSize()
  })

  /* following a peer: whenever their camera (or, lacking one, their cursor)
     moves, ease ours toward the same view. Following an agent: whenever the
     frame it works on changes (another frame, or this one growing), ease
     ours onto that frame, onto its page first; an idle agent leaves the
     camera where it is until it works again. Writes go through
     setViewportFollowing so they don't count as "our own move" and end the
     follow — everything else that touches the camera does. */
  useEffect(() => {
    let raf = 0
    let target: { x: number; y: number; zoom: number } | null = null
    /* the agent frame the camera last went to (agentFollowKey) */
    let agentKey = ''
    function step() {
      raf = 0
      const s = useStore.getState()
      if (!target || !s.following) return
      const vp = useCamera.getState().viewport
      const k = 0.35
      const next = {
        x: vp.x + (target.x - vp.x) * k,
        y: vp.y + (target.y - vp.y) * k,
        zoom: vp.zoom + (target.zoom - vp.zoom) * k,
      }
      const done =
        Math.abs(next.x - target.x) < 0.5 &&
        Math.abs(next.y - target.y) < 0.5 &&
        Math.abs(next.zoom - target.zoom) < 0.001
      s.setViewportFollowing(done ? target : next)
      if (!done) raf = requestAnimationFrame(step)
    }
    function retarget() {
      const el = ref.current
      const s = useStore.getState()
      if (!el || !s.following) return
      if (followedAgent(s)) {
        const frame = agentFollowFrame(s)
        agentKey = agentFollowKey(frame)
        if (!frame || !s.canvas) return
        const pageId = framePageId(s.canvas, frame)
        if (pageId !== s.activePageId) s.setActivePage(pageId, { keepFollow: true })
        target = fitView(el, frame, 1)
        if (!raf) raf = requestAnimationFrame(step)
        return
      }
      const leaderViewport = s.peerViewports[s.following]
      const cursor = s.cursors[s.following]
      const stage = { width: el.clientWidth, height: el.clientHeight }
      if (leaderViewport?.pageId && leaderViewport.pageId !== s.activePageId)
        s.setActivePage(leaderViewport.pageId, { keepFollow: true })
      if (leaderViewport) target = cameraToFollow(leaderViewport, stage)
      else if (cursor) target = cameraOnCursor(cursor, stage, useCamera.getState().viewport.zoom)
      else return
      if (!raf) raf = requestAnimationFrame(step)
    }
    const unsub = useStore.subscribe((s, prev) => {
      if (!s.following) {
        target = null
        agentKey = ''
        return
      }
      const started = s.following !== prev.following
      // A new leader may have no camera or frame yet.
      if (started) target = null
      if (followedAgent(s)) {
        if (started || (agentFollowInputsChanged(s, prev) && agentFollowKey(agentFollowFrame(s)) !== agentKey))
          retarget()
        return
      }
      const moved =
        s.peerViewports[s.following] !== prev.peerViewports[s.following] ||
        s.cursors[s.following] !== prev.cursors[s.following]
      if (started || moved) retarget()
    })
    /* the stage growing or shrinking changes what we can see: followers of
       ours need the new size, and if we are following, the leader's view
       has to be refitted to it */
    const el = ref.current
    const ro = new ResizeObserver(() => {
      if (!el) return
      syncStageSize()
      // Resizing can reveal frames at the same zoom, even when parking is unavailable.
      scheduleZoom()
      sendViewport(useCamera.getState().viewport, el)
      retarget()
    })
    if (el) ro.observe(el)
    return () => {
      unsub()
      ro.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [fitView, scheduleZoom])

  /* On page entry a link wins over the saved camera, which wins over the
     first-visit view. Lay it out before the new page paints, and not before
     the page's frames have arrived from the room. */
  useLayoutEffect(() => {
    /* Signing in from a guest sheet replaces the room under this stage.
       The guest join had no comments, so follow the link again after auth. */
    if (!canvasId) {
      deepLinkHandled.current = false
      cameraPage.current = null
      return
    }
    if (!activePageId || pageLoading) return
    if (deepLinkHandled.current && cameraPage.current === activePageId) return
    const state = useStore.getState()
    if (state.following) {
      cameraPage.current = activePageId
      return
    }
    const params = deepLinkHandled.current ? null : new URLSearchParams(linkSearch)
    deepLinkHandled.current = true
    /* a thread moved since its link was made is where it is now: the
       linked root's own frame wins over the one the link names */
    const linkedId = params?.get('comment')
    const linked = linkedId ? state.comments.find((c) => c.id === linkedId && !c.parentId) : undefined
    /* Editors following review mail should see the conversation index too.
       On a phone this selects the tab without opening a sheet over the pin. */
    if (linked) state.setPanelTab('comments')
    const focusId = linked ? linked.frameId : params?.get('frame')
    const target = focusId ? state.canvas?.frames.find((f) => f.id === focusId) : null
    if (target) {
      const element = params?.get('element')
      focusFrame(target, isElementId(element) ? elementIdSelector(element) : null)
      if (linked) {
        state.setInspectorOpen(false)
        state.setOpenCommentThread(linked.id)
      }
      return
    }
    const pinned = params ? linkedCanvasComment(params.get('comment')) : null
    if (pinned) {
      focusPoint(pinned)
      return
    }
    const page = params?.get('page')
    const whole = state.canvas
    if (page && whole && page !== activePageId && canvasPages(whole).some((p) => p.id === page)) {
      /* The page switch re-runs this effect on the requested page. */
      useStore.getState().setActivePage(page)
      return
    }
    if (cameraPage.current === activePageId) return
    cameraPage.current = activePageId
    const frames = currentPageCanvas()?.frames ?? []
    const saved = pageCameras.get(activePageId, stageSizeRef.current, frames.length === 1 ? frames[0]?.id : undefined)
    if (saved) setViewport(saved)
    else fitFrames(frames, 'entry')
  }, [canvasId, activePageId, pageLoading, fitFrames, focusFrame, focusPoint, linkSearch, setViewport, pageCameras])

  /* wheel: pan / pinch-zoom — needs a non-passive listener. Trackpads fire
     wheel events faster than the display refreshes, so deltas accumulate and
     flush once per animation frame: one store update (→ one React render)
     per painted frame instead of one per input event. */
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    let panX = 0
    let panY = 0
    let zoomDelta = 0
    let pivotX = 0
    let pivotY = 0

    function flush() {
      raf = 0
      const vp = useCamera.getState().viewport
      let { x, y, zoom } = vp
      if (zoomDelta !== 0) {
        /* exp(-deltaY/100) is the browser's own pinch↔wheel mapping, so the
           zoom tracks the finger spread 1:1 like Figma; per-event clamping
           (below) keeps discrete mouse-wheel notches from over-jumping */
        const factor = Math.exp(-zoomDelta * 0.01)
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor))
        const scale = next / zoom
        x = pivotX - (pivotX - x) * scale
        y = pivotY - (pivotY - y) * scale
        zoom = next
        zoomDelta = 0
      }
      x -= panX
      y -= panY
      panX = panY = 0
      useStore.getState().setViewport({ x, y, zoom })
    }

    function onWheel(e: WheelEvent) {
      /* ⌘/Ctrl+wheel (and a trackpad pinch) zooms wherever the pointer is */
      const zooming = e.ctrlKey || e.metaKey
      if (!zooming) {
        /* an overlay with its own scrollbar (an open comment thread, a menu)
           scrolls instead of panning, and keeps the turns past its end */
        const scroll = wheelScrollUnder(e.target, el!, e)
        if (scroll === 'scrolls') return
        if (scroll === 'stops') return e.preventDefault()
      }
      e.preventDefault()
      if (zooming) {
        const rect = el!.getBoundingClientRect()
        pivotX = e.clientX - rect.left
        pivotY = e.clientY - rect.top
        zoomDelta += Math.max(-40, Math.min(40, e.deltaY))
      } else if (e.shiftKey && e.deltaX === 0) {
        panX += e.deltaY
      } else {
        panX += e.deltaX
        panY += e.deltaY
      }
      if (!raf) raf = requestAnimationFrame(flush)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  /* zooms by command: ⌘0 → 100%, ⌘+ / ⌘− step, ⇧1 / ⇧2 fit everything / the
     selection, all pivoting on the view centre. (⇧R, ⇧' / ⇧C / ⌘⌥\ and the
     other canvas chords live in the action registry.) The action registry sends the
     keyboard's here (⌘ chords claimed so the browser's own page zoom stays out
     of it), and the desktop shell's View menu its menu items. */
  useEffect(
    () =>
      onViewCommand((command) => {
        const el = ref.current
        if (!el) return
        const zoom = useCamera.getState().viewport.zoom
        if (command === 'zoom-in') zoomCentered(el, zoom * 1.25)
        else if (command === 'zoom-out') zoomCentered(el, zoom / 1.25)
        else if (command === 'zoom-reset') zoomCentered(el, 1)
        else if (command === 'zoom-fit') fit()
        else if (command === 'zoom-selection') fitSelection()
      }),
    [fit, fitSelection],
  )

  /* space bar → pan mode: the stage drags the viewport instead of drawing a
     marquee, and frames let the press fall through to it. Held-space repeats
     must not re-trigger, and typing in a field is never a pan. */
  useEffect(() => {
    function canPan(e: KeyboardEvent) {
      return !isHandledKey(e) && !isTypingTarget(e.target) && !isMenuTarget(e.target) && !isModalTarget(e.target)
    }
    /* WebKit hides the pointer after every key the page handles, held-space
       repeats included (spaceScroll.ts), so with nothing focused the key is
       cancelled only when it would scroll. Anything focused keeps it cancelled:
       space is that element's own press (a <select> opens). */
    function startPan(e: KeyboardEvent) {
      const focused = document.activeElement && document.activeElement !== document.body
      if (focused || spaceWouldScroll(lastPressed, e.shiftKey)) e.preventDefault()
      if (!useStore.getState().panMode) useStore.getState().setPanMode(true)
    }
    /* a chrome button keeps focus after a click (a layer's eye), and space
       would press it again on keyup. Clicked there, space is still the pan, as
       in Figma: the button lets go of focus before its own handlers run, since
       some (the layer row's eye) keep space from bubbling. Reached by the
       keyboard, space is the keyboard's press and no pan. `:focus-visible`
       cannot tell the two apart: Chromium turns it on at the keydown itself,
       so the last input is tracked instead. Only controls are caught this
       early: Radix menus skip their own space once it is default-prevented. */
    let byPointer = false
    let lastPressed: Element | null = null
    function onPointerDownCapture(e: PointerEvent) {
      byPointer = true
      lastPressed = e.target instanceof Element ? e.target : null
    }
    function onDownCapture(e: KeyboardEvent) {
      if (e.key !== ' ') {
        byPointer = false
        return
      }
      if (!canPan(e) || !byPointer || (e.target instanceof Element && e.target.closest('[role="dialog"]'))) return
      const control = (e.target as HTMLElement).closest<HTMLElement>(PRESSABLE)
      if (!control) return
      control.blur()
      /* this keydown still reaches the control (a Radix trigger would reopen
         its menu), so it is always cancelled; the repeats land on the body */
      e.preventDefault()
      startPan(e)
    }
    function onDown(e: KeyboardEvent) {
      if (e.key !== ' ' || !canPan(e)) return
      if (!byPointer && (e.target as HTMLElement).closest(PRESSABLE)) return
      startPan(e)
    }
    function onUp(e: KeyboardEvent) {
      if (e.key === ' ') useStore.getState().setPanMode(false)
    }
    const reset = () => useStore.getState().setPanMode(false)
    window.addEventListener('pointerdown', onPointerDownCapture, true)
    window.addEventListener('keydown', onDownCapture, true)
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('pointerdown', onPointerDownCapture, true)
      window.removeEventListener('keydown', onDownCapture, true)
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [])

  /* Bare shortcut keys pick a tool, Esc returns to Select — bare keys
     only (no modifiers), and never while typing in a field. Esc is the one
     exception for canvas composers: it drops their draft and returns to Select.
     Other fields keep Escape for their own editing behavior. Z is the Zoom
     tool only while it is held: letting go returns to the tool
     before it. The key-up is read by `code` too, since ⌥ held for a zoom-out
     changes the typed character on macOS. */
  useEffect(() => {
    function release() {
      setInspectZoom(false)
      const held = zoomHeld.current
      if (!held) return
      zoomHeld.current = null
      const s = useStore.getState()
      if (s.tool === 'zoom') s.setTool(held.previous)
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code === 'KeyZ' || pressedKey(e) === 'z') release()
    }
    function onKey(e: KeyboardEvent) {
      if (isHandledKey(e) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return
      /* an open menu's typeahead keeps its letters, and its Esc only closes it */
      if (isMenuTarget(e.target) || isModalTarget(e.target)) return
      if (e.key === 'Escape') {
        if (isTypingTarget(e.target) && !e.target.closest('[data-comment-ui], [data-drawing-input]')) return
        const state = useStore.getState()
        if (state.openCommentThreadId) state.setOpenCommentThread(null)
        if (state.tool !== 'select') state.setTool('select')
        return
      }
      if (pageLoading || isTypingTarget(e.target)) return
      const next = toolForKey(pressedKey(e))
      if (!next) return
      e.preventDefault()
      const previous = useStore.getState().tool
      if (next === 'zoom' && previous === 'inspect') return setInspectZoom(true)
      if (next === 'zoom') zoomHeld.current ??= { previous }
      else zoomHeld.current = null
      useStore.getState().setTool(next)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
    }
  }, [pageLoading])

  /* ⌥ turns the Zoom tool's cursor into zoom-out, the way a click would go */
  useEffect(() => {
    if (!zooming) return
    const sync = (e: KeyboardEvent) => setAltHeld(e.altKey)
    const reset = () => setAltHeld(false)
    window.addEventListener('keydown', sync)
    window.addEventListener('keyup', sync)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', sync)
      window.removeEventListener('keyup', sync)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [zooming])

  function onPointerMove(e: React.PointerEvent) {
    drawing.onPointerMove(e)
    const { x, y } = toWorld(e.clientX, e.clientY)
    sendCursor(Math.round(x), Math.round(y))
  }

  /* the empty canvas's menu: Paste where the right-click landed, New frame */
  const openMenu = useContextMenu(
    () =>
      canvasId && (
        <ContextMenuContent>
          <PasteItem
            onSelect={() =>
              hasElementClip()
                ? pasteLayersOnCanvas(canvasId, bgAt.current)
                : pasteFrameAtScreen(canvasId, bgAt.current.x, bgAt.current.y)
            }
          />
          <ContextMenuItem onSelect={onAddFrame}>{t('stage.newFrame')}</ContextMenuItem>
        </ContextMenuContent>
      ),
  )

  return (
    <>
      {/* Keep parked documents outside the visible stage's zoom snapshot.
          One transparent pixel inside the viewport keeps their paint available. */}
      <div
        ref={parkRef}
        {...{ [TONDO_ATTR.park]: '' }}
        className="pointer-events-none absolute left-0 top-0 size-px overflow-clip opacity-0"
        style={{ zoom: layoutZoom }}
      />
      <ContextMenuArea>
        <div
          ref={ref}
          inert={pageLoading}
          /* `stage` is a behaviour hook, not a style: frameClipboard.ts queries
           `.stage` to map screen coordinates into the canvas. No CSS is
           attached to it — everything visual is in the utilities beside it. */
          className={cn(
            'stage zoom-settle absolute inset-0 touch-none overflow-clip',
            panning
              ? 'cursor-grabbing! [&_*]:cursor-grabbing!'
              : panMode || tool === 'hand'
                ? 'cursor-grab! [&_*]:cursor-grab!'
                : zooming
                  ? ZOOM_CURSOR[altHeld ? 'out' : 'in']
                  : tool === 'comment'
                    ? COMMENT_CURSOR
                    : isDrawingTool(tool)
                      ? tool === 'text'
                        ? 'cursor-text! [&_:not([data-comment-ui]_*)]:cursor-text!'
                        : tool === 'path'
                          ? PEN_CURSOR[drawing.penCursor]
                          : 'cursor-crosshair! [&_:not([data-comment-ui]_*)]:cursor-crosshair!'
                      : 'cursor-default',
          )}
          style={{ ...bounds, ...paperStyle(paper), ...(tool === 'comment' ? commentCursorStyle() : null) }}
          onPointerDownCapture={(e) => {
            leaveOutsideField(e)
            drawing.onPointerDown(e)
          }}
          onDoubleClickCapture={drawing.onDoubleClick}
          onTouchStartCapture={drawing.onTouchStart}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onContextMenu={(e) => {
            /* the empty canvas's own menu, on the paper alone: a frame claims its
             right-clicks first, and the overlays over the paper have none */
            const isBackground = e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('world')
            /* Paste and New frame are both edits */
            if (!isBackground || readOnly) return
            /* Paste drops the frame where the click landed. The menu's own
                 box is not that point: Radix positions it after mount, and
                 flips it away from a viewport edge. */
            bgAt.current = { x: e.clientX, y: e.clientY }
            openMenu(e)
          }}
        >
          {/* the pixel grid over the bare paper. Each frame draws its own over
                its document (FrameView's PixelGrid), under its pins, threads and
                grips, so nothing the canvas puts over the frames is gridded;
                it never takes the pointer */}
          <div
            hidden
            data-pixel-grid="paper"
            className="pointer-events-none absolute left-0 top-0 h-[calc(100%+16px)] w-[calc(100%+16px)] origin-top-left will-change-transform"
            style={pixelGridLines(1)}
            ref={pixelGridRef}
          />
          {/* `world` is likewise a behaviour hook: pan hit-testing checks
            classList.contains('world') to tell background from frame */}
          <div className="world absolute left-0 top-0 origin-top-left data-rezoom:**:transition-none!" ref={worldRef}>
            <CommentThreadLayer.Provider value={threadLayer}>
              <FrameLabelLayer.Provider value={labelLayer}>
                <FramePopoverLayer.Provider value={popoverLayer}>
                  <FrameStack
                    stage={ref}
                    mobile={isPhone || navigator.maxTouchPoints > 0}
                    layoutZoom={layoutZoom}
                    overview={overview}
                    onFollowLink={followFrameLink}
                    onDrawn={framesDrawn}
                  />
                </FramePopoverLayer.Provider>
              </FrameLabelLayer.Provider>
              <FlowOverlay />
              <GuideLines stage={ref} />
              <PrototypeOverlay insets={insets} bounds={bounds} />
              <PrototypeAnchorPreview />
              {clientIntegrations.map(({ id, StageOverlay }) => StageOverlay && <StageOverlay key={id} />)}
              <SnapGuides />
              <MeasureOverlay />
              <CanvasComments composeAt={composeAt} onComposeDone={dismissCompose} />
              {/* a frame's comment composer and text formatting bar, in world
                    coords (FramePopoverLayer): above the overlays before it, so a
                    prototype connector never runs across the field being typed in */}
              <div data-comment-ui className="pointer-events-none absolute top-0 left-0 z-[9]" ref={setPopoverLayer} />
              {showCursors && <Cursors />}
              {drawing.preview}
              {marquee && (
                <div
                  className="pointer-events-none absolute bg-brand/10 [box-shadow:inset_0_0_0_calc(1px/var(--zoom,1))_var(--brand)]"
                  style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
                />
              )}
            </CommentThreadLayer.Provider>
          </div>
          {/* the selected frame's size badge, in screen px (FrameLabelLayer); after
                the world so no frame, however it stacks, covers it */}
          <div className="pointer-events-none absolute inset-0" ref={bindLabelLayer} />
          {/* an open comment thread, in screen px above the badges, so no
                badge covers it; CommentPin keeps it on its pin */}
          <div data-comment-ui className="pointer-events-none absolute inset-0" ref={setThreadLayer}>
            {/* The stage is larger than the space between its panels. Leave the
                bottom controls and software keyboard clear of review actions. */}
            <div
              data-comment-area
              className="absolute"
              style={{
                ...insets,
                top: `max(${insets.top}px, var(--viewport-top, 0px))`,
                bottom: `max(${uiHidden ? 0 : Math.max(insets.bottom, 56)}px, var(--keyboard-inset, 0px))`,
              }}
            />
          </div>
          {!pageLoading && !chatCoversStage && <EmptyPageActivity insets={insets} paper={paper} />}
          {showRulers && <Rulers stage={ref} />}
        </div>
      </ContextMenuArea>
      <FollowFrame />

      {pageLoading && <StageLoading opening={!canvasId} area={bounds ?? insets} />}
      {/* the tool rail: a vertical island to the right of the Layers panel on desktop
            (the page sets --rail-left and --chrome-top), the same island
            on its side, centred above the safe area, on phones and tablets */}
      <div
        data-canvas-tools=""
        className={cn(
          'absolute bottom-[calc(8px+env(safe-area-inset-bottom))] left-1/2 z-[35] -translate-x-1/2',
          'desktop:pointer-events-none desktop:top-[var(--chrome-top,0px)] desktop:bottom-0 desktop:left-[var(--rail-left,14px)] desktop:w-10 desktop:translate-x-0',
          (uiHidden || hideTools) && 'hidden',
        )}
      >
        {!pageLoading && isDrawingTool(tool) && (
          <div
            data-drawing-hint
            className={cn(
              'pointer-events-auto absolute bottom-full left-1/2 mb-2 flex w-max max-w-[min(340px,90vw)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-pill bg-surface px-3 py-2 text-center text-label text-ink-soft shadow-pop desktop:top-0 desktop:bottom-auto desktop:left-full desktop:mb-0 desktop:ml-2.5 desktop:translate-x-0 desktop:justify-start desktop:text-left',
              !docked && 'desktop:mt-2.5',
            )}
          >
            <span>
              {tool === 'path'
                ? t('stage.hintPath')
                : tool === 'text'
                  ? t('stage.hintText', { mod: MOD_KEY })
                  : tool === 'circle'
                    ? t('stage.hintCircle')
                    : t('stage.hintShape')}
            </span>
            {drawing.pathActive && (
              <>
                <Pressable
                  layout="inline"
                  focus="ring"
                  className="font-semibold text-brand disabled:opacity-40"
                  disabled={!drawing.canFinishPath}
                  onClick={drawing.finish}
                >
                  {t('stage.finishPath')}
                </Pressable>
                <Pressable layout="inline" focus="ring" onClick={drawing.cancel}>
                  {t('common.cancel')}
                </Pressable>
              </>
            )}
          </div>
        )}
        {/* Constrain the stack to the canvas, leaving the hint outside the scroller.
            The padding gives the floating islands room to cast their shadows. */}
        <div
          className={cn(
            'desktop:h-full desktop:overflow-y-auto desktop:[scrollbar-width:none]',
            !docked && 'desktop:-mx-10 desktop:scroll-py-4 desktop:px-10 desktop:py-2.5',
          )}
        >
          <div
            data-canvas-tool-rail
            className={cn('flex flex-col [&>*]:pointer-events-auto', docked ? 'min-h-full' : 'gap-2.5')}
          >
            {panelShortcuts}
            <Toolbar
              aria-label={t('stage.canvasTools')}
              inert={pageLoading}
              aria-orientation={isPhone ? 'horizontal' : 'vertical'}
              className={cn(
                'shrink-0 phone:sm:h-10 desktop:w-10 desktop:flex-col',
                'max-sm:h-12 max-sm:rounded-panel max-sm:[&_button]:h-9 max-sm:[&_button]:w-[min(calc((100vw-48px)/9),40px)] max-sm:[&_button]:rounded-pill max-sm:[&_button_svg]:size-[17px]',
                !docked && 'studio-rail',
                pageLoading && 'opacity-40',
                docked &&
                  'desktop:grow desktop:rounded-none desktop:border-r desktop:border-line-soft desktop:shadow-none',
              )}
            >
              {/* one fill slides between tools; the buttons themselves stay
                transparent so the pill is the only thing that moves */}
              <ToolbarHighlight
                activeKey={tool}
                className={cn('max-sm:rounded-pill', docked ? 'bg-ink' : 'bg-(--silver)')}
              />
              {TOOLS.filter(
                (entry) =>
                  entry.id !== 'comment' &&
                  entry.id !== 'inspect' &&
                  entry.id !== 'zoom' &&
                  toolAllowed(entry.id, role),
              ).map((entry) => (
                <Tooltip
                  key={entry.id}
                  label={t('stage.toolTooltip', { label: t(entry.label), key: entry.key })}
                  side={isPhone ? 'top' : 'right'}
                >
                  <ToolbarButton
                    aria-label={t(entry.label)}
                    aria-pressed={tool === entry.id}
                    className="z-[1] aria-pressed:text-paper aria-pressed:hover:bg-transparent aria-pressed:hover:text-paper"
                    onClick={() => setTool(entry.id)}
                  >
                    {TOOL_ICONS[entry.id]}
                  </ToolbarButton>
                </Tooltip>
              ))}
              <ToolbarDivider className="desktop:mx-0 desktop:my-1 desktop:h-px desktop:w-[18px]" />
              <ModeSwitch canComment={canComment} />
            </Toolbar>
          </div>
        </div>
      </div>

      {/* In a wide touch window leave the middle open for the drawing tools.
          In portrait, use one compact strip instead of three floating boxes. */}
      <div
        data-canvas-tools=""
        className={cn(
          'pointer-events-none absolute z-[35] flex items-center gap-1.5 [&>*]:pointer-events-auto',
          isPhone
            ? toolsAlongBottom
              ? 'touch-tool-wings bottom-[calc(8px+env(safe-area-inset-bottom))] left-[max(10px,env(safe-area-inset-left))] right-[max(10px,env(safe-area-inset-right))]'
              : 'touch-tool-strip inset-x-0 top-[60px] mx-auto w-fit max-w-[calc(100%-12px)] gap-1 rounded-card bg-surface shadow-ring'
            : 'right-[var(--chrome-right,12px)] bottom-3.5',
          (uiHidden || hideTools) && 'hidden',
        )}
      >
        <ZoomControls
          labelRef={zoomLabelRef}
          onZoomIn={() => ref.current && zoomCentered(ref.current, useCamera.getState().viewport.zoom * 1.25)}
          onZoomOut={() => ref.current && zoomCentered(ref.current, useCamera.getState().viewport.zoom / 1.25)}
          onZoomTo={(zoom) => ref.current && zoomCentered(ref.current, zoom)}
          onFit={fit}
          onFitSelection={fitSelection}
        />
        {isPhone && mobileShortcuts}
      </div>
    </>
  )
}

/** The empty canvas's Paste, drawn when its menu opens: whether there is a
 *  frame or layer to paste is read then, as the Stage is not drawn again on a copy. */
function PasteItem({ onSelect }: { onSelect: () => void }) {
  const t = useT()
  return (
    <ContextMenuItem disabled={!hasFrameClip() && !hasElementClip()} onSelect={onSelect}>
      {t('stage.paste')}
      <MenuHint>{MOD_KEY}V</MenuHint>
    </ContextMenuItem>
  )
}

type Mode = 'edit' | 'prototype' | 'comment' | 'inspect'

const MODES: { id: Mode; label: PlainMessageKey; icon: React.ReactNode }[] = [
  { id: 'edit', label: 'stage.modeEdit', icon: <EditModeIcon /> },
  { id: 'prototype', label: 'stage.modePrototype', icon: <PrototypeModeIcon /> },
  { id: 'inspect', label: 'inspector.inspect', icon: TOOL_ICONS.inspect },
  { id: 'comment', label: 'stage.modeComment', icon: <CommentIcon /> },
]

/** The rail's foot: Edit, Prototype, Inspect or Comment. Inspect and Comment
 *  are tools (Esc drops either back to Select); the other two are
 *  `prototypeMode` with any other tool. Radios, not pressed buttons, so the
 *  tool highlight (which follows `aria-pressed`) never lands on them; the
 *  chosen mode wears a ring instead of the sliding fill. Like any radio
 *  group it is one tab stop, and the arrow keys move and pick. The phone
 *  strip has no room for all four at touch size, so it keeps Inspect and Comment
 *  (any tool leaves it; Prototype mode moves to the canvas actions sheet). */
function ModeSwitch({ canComment }: { canComment: boolean }) {
  const t = useT()
  const mode = useStore((s): Mode =>
    s.tool === 'inspect' || s.tool === 'comment' ? s.tool : s.prototypeMode ? 'prototype' : 'edit',
  )
  const pick = (next: Mode) => {
    const s = useStore.getState()
    if (next === 'comment' || next === 'inspect') return s.setTool(next)
    s.setPrototypeMode(next === 'prototype')
    if (s.tool === 'comment' || s.tool === 'inspect') s.setTool('select')
  }
  const modes = MODES.filter((m) => m.id !== 'comment' || canComment)
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    /* only the visible radios: the phone strip hides Edit and Prototype */
    const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')].filter((r) => r.offsetParent)
    const at = radios.indexOf(document.activeElement as HTMLElement)
    const next = radios[(at + step + radios.length) % radios.length]
    next?.focus()
    next?.click()
  }
  return (
    <div
      role="radiogroup"
      aria-label={t('stage.canvasMode')}
      className="flex items-center gap-0.5 desktop:flex-col"
      onKeyDown={onKeyDown}
    >
      {modes.map((m) => (
        <Tooltip
          key={m.id}
          label={m.id === 'inspect' ? t('stage.toolTooltip', { label: t(m.label), key: 'I' }) : t(m.label)}
          side="right"
        >
          <ToolbarButton
            role="radio"
            aria-label={t(m.label)}
            aria-checked={mode === m.id}
            tabIndex={mode === m.id ? 0 : -1}
            className={cn(
              m.id === 'inspect'
                ? 'aria-checked:bg-ink aria-checked:text-paper aria-checked:hover:bg-ink aria-checked:hover:text-paper'
                : 'aria-checked:bg-surface aria-checked:text-ink aria-checked:shadow-ring',
              (m.id === 'edit' || m.id === 'prototype') && 'max-sm:hidden',
            )}
            onClick={() => pick(m.id)}
          >
            {m.icon}
          </ToolbarButton>
        </Tooltip>
      ))}
    </div>
  )
}

const NO_FRAMES: Frame[] = []

/* the order frames mount in: creation, then id (frames copied together
   share a creation time), neither of which ever changes */
function byCreation(a: Frame, b: Frame) {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The page's frames, in paint order (back to front, as the store keeps
 *  them). They mount in creation order and stack by z-index: moving an
 *  iframe in the DOM reloads it, so a restack must not move any. The layer
 *  isolates the stack, so the overlays after it (cursors, guides, the
 *  marquee) stay above every frame. */
const FrameStack = memo(function FrameStack({
  stage,
  mobile,
  layoutZoom,
  overview,
  onFollowLink,
  onDrawn,
}: {
  layoutZoom: number
  overview: number
  onFollowLink: (source: Frame, href: string) => void
  stage: React.RefObject<HTMLElement | null>
  mobile: boolean
  /** told the frames once their boxes are in (useParkedFrames) */
  onDrawn: (frames: readonly Frame[]) => void
}) {
  const firstEdit = useFirstDesign((design) => design?.frameId)
  const frames = usePageCanvas()?.frames ?? NO_FRAMES
  const pending = useStore((s) => s.pendingFrames)
  const drafts = useAgentDrafts()
  const shown = useFrameWindow(stage, frames, mobile, drafts)
  const previews = useStagePreviewCache()
  const mounted = useMemo(
    () => frames.filter((f) => !shown || f.hidden || shown.has(f.id)).sort(byCreation),
    [frames, shown],
  )
  useLayoutEffect(() => onDrawn(mounted), [mounted, onDrawn])
  const rank = useMemo(() => new Map(frames.map((f, i) => [f.id, i + 1])), [frames])
  return (
    <div className="absolute top-0 left-0 isolate">
      {mounted.map((f) =>
        f.hidden ? (
          <HiddenFrameView key={f.id} frame={f} stack={rank.get(f.id)} />
        ) : (
          <StageFrame
            key={f.id}
            frame={f}
            mode={shown?.get(f.id)}
            draft={!f.html && drafts.has(f.id)}
            pending={!!pending[f.id]}
            previews={previews}
            stack={rank.get(f.id)}
            firstEdit={firstEdit === f.id}
            mobile={mobile}
            layoutZoom={layoutZoom}
            overview={layoutZoom !== 1 ? 1 : overview}
            onFollowLink={onFollowLink}
          />
        ),
      )}
      <AgentDrafts frames={frames} stage={stage} ids={drafts} />
    </div>
  )
})

const StageFrame = memo(function StageFrame({
  frame,
  mode,
  overview,
  pending,
  draft,
  previews,
  stack,
  ...view
}: Omit<React.ComponentProps<typeof FrameView>, 'previewRef'> & {
  mode?: FrameMode
  overview: number
  pending: boolean
  draft: boolean
  previews: ReturnType<typeof useStagePreviewCache>
}) {
  // Keep the decoded image across promotion and an explicit boot retry.
  const [attempt, setAttempt] = useState(0)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const pinnedEdge = typeof mode === 'object' ? mode.preview : undefined
  // Mobile already budgets live documents at full device density. Changing
  // iframe zoom at overview thresholds can reflow or crop them on iOS.
  // Only a pinned, over-budget animation needs a lower-density surface.
  const divisor =
    overview > 1 && (!view.mobile || pinnedEdge) && !isCanvasElement(frame.html)
      ? frameDivisor(frame.width, frame.height, overview)
      : 1
  const playbackDivisor = pinnedEdge && fitsPlayback(frame, divisor) ? divisor : 1
  const previewRef = useMemo(
    () => ({
      imageRef,
      pool: previews.pool,
      pinned: pinnedEdge ? { edge: pinnedEdge, cache: previews, playbackDivisor } : undefined,
      retry: () => setAttempt((n) => n + 1),
    }),
    [previews, pinnedEdge, playbackDivisor],
  )
  const placeholder = useStore((s) => (draft || mode === 'draft') && s.selectedId !== frame.id)
  const agentEdge = useStore(
    (s) =>
      typeof mode === 'number' &&
      !draft &&
      (!!s.streams[frame.id] || editorsFor(s.presences, frame.id).some((p) => p.kind === 'agent')),
  )
  if (placeholder || (pending && !frame.html) || typeof mode === 'number') {
    return (
      <Pressable
        type="button"
        data-agent-draft={placeholder ? frame.id : undefined}
        data-agent-edge={agentEdge || undefined}
        data-frame-pending={pending ? frame.id : undefined}
        data-frame-preview={typeof mode === 'number' ? frame.id : undefined}
        aria-label={frame.name}
        className={cn('absolute text-ink-faint', placeholder ? 'bg-paper-deep' : 'overflow-hidden bg-paper-deep/40')}
        style={{
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
          zIndex: stack,
          transform: frame.rotation ? 'rotate(' + frame.rotation + 'deg)' : undefined,
        }}
        onClick={() => useStore.getState().select(frame.id)}
      >
        {placeholder ? (
          <span
            className="absolute bottom-full left-0 origin-bottom-left truncate pb-1 text-label font-semibold text-ink-soft"
            style={{ width: 'calc(100% * var(--zoom, 1))', transform: 'scale(calc(1 / var(--zoom, 1)))' }}
          >
            {frame.name}
          </span>
        ) : (
          <StagePreview
            frame={frame}
            edge={typeof mode === 'number' ? mode : undefined}
            cache={previews}
            previewRef={previewRef}
          />
        )}
      </Pressable>
    )
  }
  return (
    <ErrorBoundary resetKey={frame} fallback={(retry) => <FrameFailed frame={frame} stack={stack} retry={retry} />}>
      <FrameView
        key={attempt}
        {...view}
        layoutZoom={!view.mobile && divisor > 1 ? divisor : view.layoutZoom}
        frame={frame}
        stack={stack}
        previewRef={view.mobile ? previewRef : undefined}
      />
    </ErrorBoundary>
  )
})
