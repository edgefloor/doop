import { parse, type Expression, type Property, type Program, type Statement } from 'acorn'

const writes = new Set([
  'create_frame',
  'workspace_create_frame',
  'set_frame_html',
  'append_frame_html',
  'edit_frame_html',
])

export function watchesDraft(tool: string) {
  return tool === 'code_mode' || writes.has(tool)
}

export const draftLabels = {
  creating: 'Creating a screen',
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

const MAX_UPCOMING = 32
type Creation = { width?: number; height?: number; x?: number; y?: number; pageId?: string }

// Recognize a small set of unconditional batches. Never run expressions,
// inspect the contents of list entries, or count code in arbitrary callbacks.
function target(program: Program, length: number) {
  const literals = new Map<string, Value>()
  const creates: Creation[] = []
  let frameId: string | undefined
  function count(list: Expression) {
    const value = list.type === 'Identifier' ? literals.get(list.name) : list
    if (value?.type !== 'ArrayExpression' || value.elements.some((e) => !e || e.type === 'SpreadElement')) return 0
    return value.elements.length
  }
  function record(expr: Value | null | undefined, times = 1) {
    const action = write(expr, length, literals)
    if (!action) return
    if (action.frameId) frameId = action.frameId
    if (action.create) {
      for (let i = 0; i < times && creates.length < MAX_UPCOMING; i++) creates.push(action.create)
    }
  }
  function batch(expr: Value | null | undefined) {
    const call = expr?.type === 'AwaitExpression' ? expr.argument : expr
    if (call?.type !== 'CallExpression' || call.optional) return
    const m = call.callee
    if (m.type !== 'MemberExpression' || m.optional || m.computed || m.property.type !== 'Identifier') return
    const arg = call.arguments[0]
    if (m.object.type === 'Identifier' && m.object.name === 'Promise' && m.property.name === 'all') {
      if (arg?.type === 'ArrayExpression') {
        for (const e of arg.elements) if (e && e.type !== 'SpreadElement') record(e)
      } else if (arg?.type === 'CallExpression') batch(arg)
    } else if (m.property.name === 'map' && m.object.type !== 'Super' && arg?.type === 'ArrowFunctionExpression') {
      const times = count(m.object)
      if (!times || arg.params.some((p) => p.type !== 'Identifier' || p.name === 'tools')) return
      if (arg.body.type === 'BlockStatement') loopBody(arg.body, times)
      else record(arg.body, times)
    } else record(expr)
  }
  function loopBody(body: Statement, times: number) {
    if (!times) return
    const statements = body.type === 'BlockStatement' ? body.body : [body]
    // Account for complete iterations in order. A branch, early exit or
    // shadowed tools binding makes the number of writes unreliable.
    const calls: Value[] = []
    for (const s of statements) {
      if (s.type === 'ExpressionStatement') calls.push(s.expression)
      else if (s.type === 'VariableDeclaration') {
        for (const d of s.declarations) {
          if (d.id.type === 'Identifier' && d.id.name === 'tools') return
          if (d.init) calls.push(d.init)
        }
      } else if (s.type === 'ReturnStatement' && s.argument) {
        calls.push(s.argument)
        break
      } else return
    }
    const start = creates.length
    for (const call of calls) record(call)
    const iteration = creates.slice(start)
    if (!iteration.length) return
    for (let i = 1; i < times && creates.length < MAX_UPCOMING; i++)
      creates.push(...iteration.slice(0, MAX_UPCOMING - creates.length))
  }
  for (const statement of program.body) {
    if (statement.type === 'VariableDeclaration') {
      for (const { id, init } of statement.declarations) {
        if (id.type === 'Identifier') {
          if (id.name === 'tools') return
          if (statement.kind === 'const' && init) literals.set(id.name, init)
        }
        batch(init)
      }
    } else if (statement.type === 'ExpressionStatement') {
      batch(statement.expression)
    } else if (statement.type === 'ForOfStatement' && statement.left.type === 'VariableDeclaration') {
      const name = statement.left.declarations[0]?.id
      if (name?.type === 'Identifier' && name.name !== 'tools') loopBody(statement.body, count(statement.right))
    } else if (statement.type === 'ForStatement') {
      // Only a fixed zero-based range. Never run the condition or step.
      const { init, test, update } = statement
      const d =
        init?.type === 'VariableDeclaration' && init.declarations.length === 1 ? init.declarations[0] : undefined
      if (
        d?.id.type !== 'Identifier' ||
        d.id.name === 'tools' ||
        d.init?.type !== 'Literal' ||
        d.init.value !== 0 ||
        test?.type !== 'BinaryExpression' ||
        test.operator !== '<' ||
        test.left.type !== 'Identifier' ||
        test.left.name !== d.id.name ||
        update?.type !== 'UpdateExpression' ||
        update.operator !== '++' ||
        update.argument.type !== 'Identifier' ||
        update.argument.name !== d.id.name
      )
        continue
      const end = test.right.type === 'Identifier' ? literals.get(test.right.name) : test.right
      if (
        end?.type === 'MemberExpression' &&
        !end.computed &&
        end.object.type !== 'Super' &&
        end.property.type === 'Identifier' &&
        end.property.name === 'length'
      )
        loopBody(statement.body, count(end.object))
      if (end?.type === 'Literal' && typeof end.value === 'number' && Number.isSafeInteger(end.value) && end.value > 0)
        loopBody(statement.body, end.value)
    }
  }
  if (creates.length) return { creates }
  if (frameId) return { frameId }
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
  const creating = m.property.name === 'create_frame' || m.property.name === 'workspace_create_frame'
  const args = call.arguments[0]
  if (args?.type !== 'ObjectExpression') {
    // A runtime configuration still represents one call. Use default
    // placement rather than guessing dimensions from its contents.
    if (creating && args?.type !== 'SpreadElement') return { create: {} }
    return
  }
  const fields = new Map<string, Value>()
  for (const prop of args.properties) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init') return
    const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? prop.key.value : null
    if (typeof key !== 'string' || fields.has(key)) return
    const value = prop.value
    fields.set(key, value.type === 'Identifier' ? (literals.get(value.name) ?? value) : value)
  }
  function literal(key: string) {
    const node = fields.get(key)
    if (!node || node.end > length) return
    if (node.type === 'Literal') return node.value
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0]?.value.cooked
  }
  if (creating) {
    const number = (key: string) => {
      const n = literal(key)
      return typeof n === 'number' && Number.isFinite(n) ? n : undefined
    }
    const page = literal('pageId')
    return {
      create: {
        width: number('width'),
        height: number('height'),
        x: number('x'),
        y: number('y'),
        pageId: typeof page === 'string' ? page : undefined,
      },
    }
  }
  const id = literal('frame_id')
  if (typeof id === 'string' && id) return { frameId: id }
}

export function inspectDraft(tool: string, input: string) {
  if (!watchesDraft(tool)) return
  const source = tool === 'code_mode' ? input : 'await tools.' + tool + '(' + input
  let kind: keyof typeof draftLabels | undefined
  let program: Program | undefined
  const closers: string[] = []
  const options = { ecmaVersion: 'latest', sourceType: 'module' } as const
  try {
    program = parse(source, {
      ...options,
      onToken(token) {
        const tag = token.type.label
        if (tag === '(') closers.push(')')
        else if (tag === '[') closers.push(']')
        else if (tag === '{' || tag === '${') closers.push('}')
        else if (tag === ')' || tag === ']' || tag === '}') closers.pop()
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
    // Close open literals and delimiters (including a loop or batch) on
    // a private copy for syntax analysis. Never submit the result to Orbit.
    let end = ''
    if (error.message.startsWith('Unterminated template')) end = '`'
    else if (error.message.startsWith('Unterminated string')) end = source[error.pos]!
    if (end) kind = activity(source.slice(error.pos)) ?? kind
    if (end || error.pos === source.length) {
      try {
        if (closers.length <= 64) program = parse(source + end + closers.reverse().join(''), options)
      } catch {
        // A helper or nested expression can still give us an activity label.
      }
    }
  }
  const write = program && target(program, source.length)
  if (write) return { ...write, kind: kind ?? ('creates' in write ? ('creating' as const) : ('changes' as const)) }
  if (kind) return { kind }
}
