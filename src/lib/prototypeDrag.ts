import { canvasPages, framePageId } from '../../shared/pages'
import { DEFAULT_PROTO_DURATION, targetsFrame, type Interaction } from '../../shared/prototype'
import type { Frame } from '../../shared/types'
import { clientToWorld, frameAtPoint } from './commentMove'
import { t, type PlainMessageKey } from './i18n'
import { frameHtmlReady } from './pages'
import { elementInteractions, saveInteractions } from './prototype'
import { canEditOpenCanvas, useStore } from './store'

/** Playback takes the first matching trigger. A later click would be unreachable. */
export function clickLink(html: string, selector: string) {
  const list = elementInteractions(html, selector)
  const click = list?.find((i) => i.trigger === 'click')
  let blocked: PlainMessageKey | undefined
  if (!list) blocked = 'panels.protoScriptElement'
  else if (click && !targetsFrame(click)) blocked = 'panels.protoClickTaken'
  // parseInteractions reads at most 20 entries, including any single-attribute action.
  else if (!click && list.length >= 20) blocked = 'panels.protoInteractionLimit'
  return { list, click, blocked }
}

export function linkDrop(source: Frame, clientX: number, clientY: number) {
  const { canvas, activePageId } = useStore.getState()
  const point = clientToWorld(clientX, clientY)
  const onStage = document.elementFromPoint(clientX, clientY)?.closest('.stage')
  const over = canvas && onStage ? frameAtPoint(canvas, activePageId ?? canvasPages(canvas)[0]!.id, point) : undefined
  return { ...point, clientX, clientY, over: over?.id === source.id ? undefined : over }
}

/** Resolve from the release itself. A peer can replace the source markup or move a
 *  different frame under a stationary pointer between the last move and the drop. */
export function finishLink(
  source: Frame,
  selector: string,
  previous: ReturnType<typeof linkDrop>,
  clientX: number,
  clientY: number,
) {
  const s = useStore.getState()
  const picked = s.selectedElement
  if (!s.prototypeMode || !canEditOpenCanvas(s) || picked?.frameId !== source.id || picked.selector !== selector) return
  if (!s.canvas || s.canvas.id !== source.canvasId) return
  const live = s.canvas.frames.find((f) => f.id === source.id)
  if (!live || live.hidden || !frameHtmlReady(s, source.id)) return
  const page = s.activePageId ?? canvasPages(s.canvas)[0]!.id
  if (framePageId(s.canvas, live) !== page || framePageId(s.canvas, source) !== page) return
  const { over } = linkDrop(source, clientX, clientY)
  if (!over) return
  const stationary = clientX === previous.clientX && clientY === previous.clientY
  if (source.html !== live.html || (stationary && previous.over?.id !== over.id)) {
    return s.pushNotice(t('panels.protoDragChanged'))
  }
  const { list, click, blocked } = clickLink(live.html, selector)
  if (blocked) return s.pushNotice(t(blocked))
  if (!list || click?.target === over.id) return
  const next: Interaction = click
    ? { ...click, target: over.id }
    : { trigger: 'click', action: 'navigate', target: over.id, transition: 'instant', duration: DEFAULT_PROTO_DURATION }
  const updated = click ? list.map((item) => (item === click ? next : item)) : [...list, next]
  if (!saveInteractions(live, selector, updated)) return s.pushNotice(t('inspector.layerNotEditable'))
  const multiple = list.some((item) => item !== click && item.trigger === 'click')
  s.pushNotice(t(multiple ? 'panels.protoFirstLinked' : 'panels.protoLinked', { name: over.name }))
}
