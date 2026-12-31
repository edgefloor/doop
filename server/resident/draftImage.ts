import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'

// A draft is only ever decoded as an image. Rebuild the static visual subset
// instead of forwarding source, comments, scripts, links or resource URLs.
const tags = new Set(
  (
    'html head body style div span section article aside header footer main nav h1 h2 h3 h4 h5 h6 ' +
    'p b i strong em small a ul ol li table thead tbody tr th td label button br hr figure figcaption blockquote ' +
    'svg path g rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop'
  ).split(' '),
)
const attrs = new Set(
  (
    'class id style width height viewBox x y x1 y1 x2 y2 d points transform cx cy r rx ry fill stroke ' +
    'stroke-width stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity offset stop-color stop-opacity text-anchor'
  ).split(' '),
)

function xml(value: string) {
  return value
    .replace(/\p{Surrogate}/gu, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function css(value: string) {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\s*\([^)]*\)/gi, 'none')
}

export function draftImage(html: string, width: number, height: number) {
  if (!html || width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > 4_000_000) return
  // Leave the unfinished tag/text at the stream edge out of the picture.
  const end = html.lastIndexOf('>')
  if (end < 0 || end > 32768) return
  let nodes = 0
  let visible = false
  function render(node: Tree.ChildNode, depth: number): string {
    if (++nodes > 900 || depth > 48) return ''
    if ('value' in node) {
      if (node.parentNode?.nodeName === 'style') return xml(css(node.value))
      if (node.value.trim()) visible = true
      return xml(node.value)
    }
    if (!('tagName' in node) || !tags.has(node.tagName)) return ''
    const tag = node.tagName
    if (tag === 'svg') visible = true
    let props = tag === 'html' || tag === 'svg' ? ' xmlns="' + node.namespaceURI + '"' : ''
    for (const { name, value } of node.attrs) {
      if (attrs.has(name)) props += ' ' + name + '="' + xml(css(value)) + '"'
    }
    return (
      '<' + tag + props + '>' + node.childNodes.map((child) => render(child, depth + 1)).join('') + '</' + tag + '>'
    )
  }
  const doc = parse(html.slice(0, end + 1))
  const body = doc.childNodes.map((node) => render(node, 0)).join('')
  if (!visible || body.length > 32768) return
  const scale = Math.min(1, 960 / Math.max(width, height))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" viewBox="0 0 ${width} ${height}"><foreignObject width="${width}" height="${height}">${body}</foreignObject></svg>`
}
