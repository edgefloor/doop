/** Only an open conversation observes the space between the canvas panels.
 * Keep the pin in world space and slide the card, flipping above the pin
 * when its actions would run off the bottom. Camera ticks use cached sizes. */
export function placeThread(layer: HTMLElement, anchor: HTMLElement, align: 'left' | 'center' | 'right') {
  const area = layer.querySelector<HTMLElement>('[data-comment-area]')
  const card = anchor.querySelector<HTMLElement>('[data-comment-popover]')
  if (!area || !card) return
  const gap = 8
  let left = 0
  let right = 0
  let top = 0
  let bottom = 0
  let stageWidth = 0
  let stageHeight = 0
  let width = 0
  let height = 0

  const position = () => {
    const x = parseFloat(anchor.style.left)
    const y = parseFloat(anchor.style.top)
    const w = parseFloat(anchor.style.width)
    const h = parseFloat(anchor.style.height)
    if (!Number.isFinite(x + y + w + h)) return
    /* At either edge of a frame, hang the card toward the empty canvas.
       Leave the pin under its rounded corner as space allows. */
    const inset = align === 'left' ? width - 24 : align === 'right' ? 24 : width / 2
    const preferredX = x + w / 2 - inset
    const below = y + h + gap
    const above = y - gap - height
    const preferred = below + height > bottom && y - top > bottom - y - h ? above : below
    /* Panning away takes the card with the pin. */
    const inView = x + w >= 0 && x <= stageWidth && y + h >= 0 && y <= stageHeight
    /* Long conversations scroll inside the card. Leave the pin and its
       design detail exposed whenever there is room for the reply field. */
    const room = Math.max(y - gap - top, bottom - below)
    const limit = Math.max(136, Math.min(bottom - top, Math.max(192, room)))
    card.style.maxHeight = `${Math.floor(limit)}px`
    const cardX = inView ? Math.max(left, Math.min(preferredX, right - width)) : preferredX
    const cardY = inView ? Math.max(top, Math.min(preferred, bottom - height)) : below
    card.style.left = `${cardX - x + width / 2}px`
    card.style.top = `${cardY - y}px`
  }
  const measure = () => {
    left = area.offsetLeft + gap
    right = left + area.offsetWidth - 2 * gap
    top = area.offsetTop + gap
    bottom = top + area.offsetHeight - 2 * gap
    stageWidth = layer.clientWidth
    stageHeight = layer.clientHeight
    card.style.maxWidth = `${Math.max(220, right - left)}px`
    width = card.offsetWidth
    height = card.offsetHeight
    position()
  }
  const observer = new ResizeObserver(measure)
  observer.observe(area)
  observer.observe(card)
  measure()
  return { position, disconnect: () => observer.disconnect() }
}

/** A new comment starts in a counter-scaled world layer. Keep its original
 * attachment and correct only the part that would land behind the chrome. */
export function fitComposer(layer: HTMLElement, card: HTMLElement) {
  const area = layer.querySelector<HTMLElement>('[data-comment-area]')
  if (!area) return
  const place = () => {
    const bounds = area.getBoundingClientRect()
    card.style.translate = ''
    const box = card.getBoundingClientRect()
    const dx = Math.max(bounds.left + 8 - box.left, Math.min(0, bounds.right - 8 - box.right))
    const dy = Math.max(bounds.top + 8 - box.top, Math.min(0, bounds.bottom - 8 - box.bottom))
    card.style.translate = `${dx}px ${dy}px`
  }
  const observer = new ResizeObserver(place)
  observer.observe(area)
  observer.observe(card)
  place()
  return () => observer.disconnect()
}
