import { flexSizeAxis } from '../lib/flexLayout'
import { sheetOutranksInline } from './inlineStyle'
import { designRect } from './bleed'
import type { ElementInfo, FrameFill } from '../lib/frameBridge'
import { isLocked, styleTarget } from './dom'
import { colorAlphaOf, px } from './cssValues'
import { elementGeometry, renderedBox, renderScale } from './geometry'
import { inspectFonts } from './fontInspection'
import { imageFill } from './images'
import { isTextBlock, textStyleSummary } from './text'
import { textPaint } from './textPaint'
import { vectorInfo } from './vector'

/* The Design panel cannot read computed styles across the sandbox, so it
   asks for a summary of one element (inspect) or of the frame's own fill
   (rootFill), and writes changes back as inline styles (styles.ts). */

type BorderSide = 'Top' | 'Right' | 'Bottom' | 'Left'

// Keep rem, percentages and tokens editable while the inline declaration
// wins. A matching !important rule can take over at a breakpoint. Reading
// the cascade must not change the style attribute, even temporarily.
function layoutValue(el: HTMLElement, property: string, computed: string) {
  const authored = el.style.getPropertyValue(property)
  if (!authored || authored === computed) return computed
  // These units survive computation. A difference already proves an override,
  // even when a cross-origin stylesheet hides its rules from the CSSOM.
  if (/^[\d.]+(?:px|%)$/.test(authored)) return computed
  if (el.style.getPropertyPriority(property)) return authored
  return sheetOutranksInline(el, property, authored) ? computed : authored
}

function dimensionValue(el: HTMLElement, axis: 'width' | 'height', cs: CSSStyleDeclaration): string {
  // Unlike getComputedStyle's used px size, Typed OM retains stylesheet percentages/auto.
  try {
    if (el.computedStyleMap) return String(el.computedStyleMap().get(axis))
  } catch {
    /* an engine without Typed OM for this property */
  }
  // Without Typed OM the browser returns a stretched rectangle even when a
  // percentage still wins, so check the cascade before using that fallback.
  const authored = el.style.getPropertyValue(axis)
  return authored && (el.style.getPropertyPriority(axis) || !sheetOutranksInline(el, axis, authored))
    ? authored
    : cs[axis]
}

/* Chrome 158 computes flex-start and flex-end as flow-start and flow-end; the
   panel, and the CSS it writes, keep the names every engine reads */
export function flexAlignment(value: string): string {
  return value.replace(/flow-(start|end)/, 'flex-$1')
}

// Read the parallel background lists together. Short lists repeat across images.
function background(el: HTMLElement, cs: CSSStyleDeclaration, inline: Record<string, string>) {
  const image = imageFill(el, cs)
  const shorthand = el.style.background
  if (!el.style.backgroundImage && shorthand.includes('var(')) {
    inline.background = shorthand
    // A custom property may contain the entire shorthand. Reuse its
    // reference only when it also parses as the corresponding longhand.
    const name = /^var\(\s*(--[\w-]+)\s*\)$/.exec(shorthand)?.[1]
    if (name) {
      const value = cs.getPropertyValue(name)
      if (CSS.supports('color', value)) inline['background-color'] = shorthand
      else if (CSS.supports('background-image', value)) inline['background-image'] = shorthand
    }
  }
  const backgroundImage = cs.backgroundImage !== 'none' ? cs.backgroundImage : undefined
  const backgroundLayers: Record<string, string> = {}
  if (backgroundImage || el.style.backgroundSize || el.style.backgroundPosition) {
    for (const name of ['size', 'position', 'repeat', 'origin', 'clip', 'attachment', 'blend-mode']) {
      const key = 'background-' + name
      backgroundLayers[key] = cs.getPropertyValue(key)
      const authored = el.style.getPropertyValue(key)
      if (authored) inline[key] = authored
    }
    if (el.style.backgroundImage) inline['background-image'] = el.style.backgroundImage
  }
  return { image, backgroundColor: cs.backgroundColor, backgroundImage, backgroundLayers }
}

export function inspect(selector: unknown, includeTextPaint = true): ElementInfo | null {
  const el = styleTarget(selector)
  if (!el || el === document.documentElement) return null
  const cs = getComputedStyle(el)
  const parentEl = el.parentElement
  const pcs = parentEl ? getComputedStyle(parentEl) : null
  let layoutParent = parentEl
  let layoutStyle = pcs
  while (layoutParent && layoutStyle!.display === 'contents') {
    layoutParent = layoutParent.parentElement
    layoutStyle = layoutParent ? getComputedStyle(layoutParent) : null
  }
  const layout = layoutStyle
    ? {
        display: layoutStyle.display,
        flexDirection: layoutStyle.flexDirection,
        flexWrap: layoutStyle.flexWrap,
        writingMode: layoutStyle.writingMode,
      }
    : null
  const widthValue = dimensionValue(el, 'width', cs)
  const heightValue = dimensionValue(el, 'height', cs)
  const axis = flexSizeAxis({ position: cs.position, layoutParent: layout, parent: null })
  // With an auto basis, line breaking uses the main size before stretching.
  let flexBase = layoutValue(el, 'flex-basis', cs.flexBasis)
  if (axis && flexBase === 'auto') flexBase = layoutValue(el, axis, axis === 'width' ? widthValue : heightValue)
  const siblings = parentEl ? parentEl.children : [el]
  let index = 0
  for (let i = 0; i < siblings.length; i++) if (siblings[i] === el) index = i + 1
  const inline: Record<string, string> = {}
  for (let j = 0; j < el.style.length; j++) {
    const name = el.style[j]!
    inline[name] = el.style.getPropertyValue(name)
  }
  // The list enumerates longhands, so a shorthand holding a var() (a design
  // token on border-radius) is only visible through the shorthand itself.
  for (const shorthand of ['border-radius', 'border-color', 'border-width', 'padding', 'gap']) {
    const shorthandValue = el.style.getPropertyValue(shorthand)
    if (shorthandValue) inline[shorthand] = shorthandValue
  }
  const classes = (el.getAttribute('class') || '').trim().split(/[ ]+/).filter(Boolean)
  let text = ''
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) text += n.nodeValue
  const textSummary = textStyleSummary(el)
  const textValues = textSummary.values || cs
  const paint = includeTextPaint && textPaint(el)
  const fontStyle = textValues.fontStyle!.split(' ')[0]!
  const fontFamily = textValues.fontFamily!
  const fontWeight = textValues.fontWeight!
  let drawn: BorderSide = 'Top'
  for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
    if (Number(px(cs[`border${side}Width`])) > 0 && cs[`border${side}Style`] !== 'none') {
      drawn = side
      break
    }
  }
  const media = el as HTMLElement & Partial<HTMLImageElement> & Partial<HTMLVideoElement>
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    classes,
    parent:
      parentEl && parentEl !== document.documentElement
        ? {
            tag: parentEl.tagName.toLowerCase(),
            id: parentEl.id || '',
            className: (parentEl.getAttribute('class') || '').trim().split(/[ ]+/)[0] || '',
            display: pcs!.display,
            flexDirection: pcs!.flexDirection,
            flexWrap: pcs!.flexWrap,
            writingMode: pcs!.writingMode,
          }
        : null,
    layoutParent: layout,
    index,
    count: siblings.length,
    inline,
    hasText: text.replace(/\s+/g, '') !== '' || isTextBlock(el),
    rect: designRect(el),
    geometry: elementGeometry(el),
    scale: renderScale(el, designRect(el)),
    box: renderedBox(el, designRect(el)),
    position: cs.position,
    display: cs.display,
    flexDirection: cs.flexDirection,
    flexWrap: cs.flexWrap,
    justifyContent: flexAlignment(cs.justifyContent),
    alignItems: flexAlignment(cs.alignItems),
    writingMode: cs.writingMode,
    width: px(cs.width),
    height: px(cs.height),
    widthValue,
    heightValue,
    flexGrow: px(cs.flexGrow),
    flexShrink: Number(cs.flexShrink),
    flexBase,
    boxSizing: cs.boxSizing,
    boxExtras: {
      width:
        parseFloat(cs.paddingLeft) +
        parseFloat(cs.paddingRight) +
        parseFloat(cs.borderLeftWidth) +
        parseFloat(cs.borderRightWidth),
      height:
        parseFloat(cs.paddingTop) +
        parseFloat(cs.paddingBottom) +
        parseFloat(cs.borderTopWidth) +
        parseFloat(cs.borderBottomWidth),
    },
    aspectRatio: cs.aspectRatio,
    naturalAspectRatio:
      media.naturalWidth && media.naturalHeight
        ? media.naturalWidth / media.naturalHeight
        : media.videoWidth && media.videoHeight
          ? media.videoWidth / media.videoHeight
          : null,
    minWidth: cs.minWidth,
    minHeight: cs.minHeight,
    rowGap: layoutValue(el, 'row-gap', cs.rowGap),
    columnGap: layoutValue(el, 'column-gap', cs.columnGap),
    padding: [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)],
    opacity: px(cs.opacity),
    visibility: cs.visibility,
    clipsContent: /^(hidden|clip)$/.test(cs.overflowX) && /^(hidden|clip)$/.test(cs.overflowY),
    ...background(el, cs, inline),
    /* rounded: the crisp-render zoom snaps hairlines to device pixels */
    borderWidths: [
      Math.round(Number(px(cs.borderTopWidth))),
      Math.round(Number(px(cs.borderRightWidth))),
      Math.round(Number(px(cs.borderBottomWidth))),
      Math.round(Number(px(cs.borderLeftWidth))),
    ],
    borderStyle: cs[`border${drawn}Style`],
    borderColor: cs[`border${drawn}Color`],
    borderRadius: px(cs.borderTopLeftRadius),
    vector: vectorInfo(el),
    color: textValues.color!,
    fontSize: px(textValues.fontSize!),
    fontWeight,
    fontStyle,
    lineHeight: textValues.lineHeight!,
    letterSpacing: textValues.letterSpacing!,
    fontFamily,
    metricBindings: textSummary.values ? textSummary.metricBindings : undefined,
    fontBindings: textSummary.fontBindings,
    mixedFontStacks: textSummary.mixedFontStacks,
    textMixed: textSummary.mixed,
    ...(paint && { textPaint: paint }),
    ...inspectFonts(fontFamily, fontWeight, fontStyle, textSummary.sample),
    textAlign: cs.textAlign,
    direction: cs.direction,
  }
}

/* The frame's fill, as Figma's frame Fill: the root element that paints
   the frame's background. The body's paint covers the whole frame while
   the root has none (CSS propagates it to the canvas); once the root is
   painted too, the body paints only its own box, so it is the fill only
   while that box covers most of the frame (a centred column is not). */
export function rootFill(): FrameFill {
  const html = document.documentElement
  const body = document.body
  const el = body && !(painted(html) && (!painted(body) || !coversFrame(body))) ? body : html
  const cs = getComputedStyle(el)
  const inline: Record<string, string> = {}
  const color = el.style.getPropertyValue('background-color')
  if (color) inline['background-color'] = color
  return {
    selector: el === body ? 'body' : 'html',
    ...background(el, cs, inline),
    inline,
    locked: isLocked(el),
  }
}

function painted(el: Element): boolean {
  const cs = getComputedStyle(el)
  return colorAlphaOf(cs.backgroundColor) > 0 || cs.backgroundImage !== 'none'
}

function coversFrame(el: Element): boolean {
  const r = el.getBoundingClientRect()
  const w = document.documentElement.clientWidth
  const h = document.documentElement.clientHeight
  const seen =
    Math.max(0, Math.min(r.right, w) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, h) - Math.max(r.top, 0))
  return w * h > 0 && seen / (w * h) >= 0.5
}
