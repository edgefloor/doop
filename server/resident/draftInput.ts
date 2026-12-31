import { parse, type Property, type Program } from 'acorn'

const writes = new Set(['set_frame_html', 'append_frame_html', 'edit_frame_html'])

export function watchesDraft(tool: string) {
  return tool === 'code_mode' || writes.has(tool)
}

export const draftLabels = {
  illustration: 'Drawing illustrations',
  styles: 'Preparing styles',
  layout: 'Composing layout',
  changes: 'Composing changes',
}

function activity(text: string): keyof typeof draftLabels | undefined {
  // Look only in string tokens, including the open token at the stream edge.
  const svg = text.lastIndexOf('<svg')
  const css = text.lastIndexOf('<style')
  if (svg >= 0 && svg > text.lastIndexOf('</svg>')) return 'illustration'
  if (css >= 0 && css > text.lastIndexOf('</style>')) return 'styles'
  if (/<(?:html|body|div|section|main|article|header|footer|nav|button|h[1-6]|p)\b/i.test(text)) return 'layout'
  if (svg >= 0 || /<(?:path|circle|rect|polygon|g)\b/.test(text)) return 'illustration'
  if (css >= 0 || /\{\s*[\w-]+\s*:/.test(text)) return 'styles'
}

type Value = Property['value']

// Read the contiguous string prefix, stopping at the first runtime value.
// Bound expansion separately from source size (e.g. const b = a + a).
function markup(value: Value | undefined, literals: Map<string, Value>) {
  let html = ''
  let steps = 0
  function append(text: string) {
    if (html.length + text.length > 32768) return false
    html += text
    return true
  }
  function visit(node: Value | undefined, depth: number): boolean {
    if (!node || depth > 24 || ++steps > 512) return false
    if (node.type === 'Identifier') return visit(literals.get(node.name), depth + 1)
    if (node.type === 'Literal') return typeof node.value === 'string' && append(node.value)
    if (node.type === 'BinaryExpression' && node.operator === '+' && node.left.type !== 'PrivateIdentifier')
      return visit(node.left, depth + 1) && visit(node.right, depth + 1)
    if (node.type !== 'TemplateLiteral') return false
    for (const [i, quasi] of node.quasis.entries()) {
      if (quasi.value.cooked == null || !append(quasi.value.cooked)) return false
      if (!quasi.tail && !visit(node.expressions[i], depth + 1)) return false
    }
    return true
  }
  visit(value, 0)
  return html || undefined
}

// Only top-level calls with explicit destinations. A following screenshot
// or other statement in the same script must not displace a ready preview.
function target(program: Program, length: number) {
  const literals = new Map<string, Value>()
  let latest
  for (const statement of program.body) {
    if (statement.type === 'VariableDeclaration') {
      for (const { id, init } of statement.declarations) {
        if (id.type === 'Identifier') {
          if (id.name === 'tools') return
          if (statement.kind === 'const' && init) literals.set(id.name, init)
        }
        latest = write(init, length, literals) ?? latest
      }
    } else if (statement.type === 'ExpressionStatement') {
      latest = write(statement.expression, length, literals) ?? latest
    }
  }
  return latest
}

function write(expr: Value | null | undefined, length: number, literals: Map<string, Value>) {
  if (!expr) return
  const call = expr.type === 'AwaitExpression' ? expr.argument : expr
  if (call.type !== 'CallExpression' || call.optional || call.arguments.length !== 1) return
  const m = call.callee
  if (
    m.type !== 'MemberExpression' ||
    m.optional ||
    m.computed ||
    m.object.type !== 'Identifier' ||
    m.object.name !== 'tools' ||
    m.property.type !== 'Identifier' ||
    !writes.has(m.property.name)
  )
    return
  const args = call.arguments[0]
  if (args?.type !== 'ObjectExpression') return
  const fields = new Map<string, Value>()
  for (const prop of args.properties) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init') return
    const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? prop.key.value : null
    if (typeof key !== 'string' || fields.has(key)) return
    const value = prop.value
    fields.set(key, value.type === 'Identifier' ? (literals.get(value.name) ?? value) : value)
  }
  const id = fields.get('frame_id')
  if (!id || id.end > length) return
  const frameId =
    id.type === 'Literal'
      ? id.value
      : id.type === 'TemplateLiteral' && !id.expressions.length
        ? id.quasis[0]?.value.cooked
        : undefined
  if (typeof frameId !== 'string' || !frameId) return
  const start = fields.get('start')
  const value =
    m.property.name === 'set_frame_html'
      ? fields.get('html')
      : m.property.name === 'append_frame_html' && start?.type === 'Literal' && start.value === true
        ? fields.get('html_chunk')
        : undefined
  return { frameId, html: markup(value, literals) }
}

export function inspectDraft(tool: string, input: string) {
  if (!watchesDraft(tool)) return
  const source = tool === 'code_mode' ? input : 'await tools.' + tool + '(' + input
  let kind: keyof typeof draftLabels | undefined
  let program: Program | undefined
  const options = { ecmaVersion: 'latest', sourceType: 'module' } as const
  try {
    program = parse(source, {
      ...options,
      onToken(token) {
        if (
          (token.type.label === 'string' || token.type.label === 'template') &&
          'value' in token &&
          typeof token.value === 'string'
        )
          kind = activity(token.value) ?? kind
      },
    })
  } catch (error) {
    if (!(error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number')) return
    // Close only an unfinished literal and its enclosing argument list, on
    // a private copy for syntax analysis. Never submit the result to Orbit.
    let end = ''
    if (error.message.startsWith('Unterminated template')) end = '`'
    else if (error.message.startsWith('Unterminated string')) end = source[error.pos]!
    if (end) kind = activity(source.slice(error.pos)) ?? kind
    if (end || error.pos === source.length) {
      try {
        program = parse(source + end + (source.trimEnd().endsWith('}') && !end ? ')' : '})'), options)
      } catch {
        // A helper or nested expression can still give us an activity label.
      }
    }
  }
  const write = program && target(program, source.length)
  if (write) return { ...write, kind: kind ?? ('changes' as const) }
  if (kind) return { kind }
}
