import {
  parse,
  type Expression,
  type Pattern,
  type ArrowFunctionExpression,
  type Property,
  type Program,
  type Statement,
} from 'acorn'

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

type DraftKind = 'creating' | 'illustration' | 'styles' | 'layout' | 'changes'

function activity(text: string): DraftKind | undefined {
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
type Creation = { unresolved?: true; width?: number; height?: number; x?: number; y?: number; pageId?: string }

// Look only at expressions evaluated unconditionally. In particular a function
// body isn't a call, and a string containing a program is still just data.
function target(program: Program, length: number, unsafeSpreads: ReadonlySet<string>) {
  const literals = new Map<string, Value>()
  const creates: Creation[] = []
  let frameId: string | undefined
  function count(list: Expression) {
    const value = list.type === 'Identifier' ? literals.get(list.name) : list
    if (value?.type !== 'ArrayExpression' || value.elements.some((e) => !e || e.type === 'SpreadElement')) return 0
    return value.elements.length
  }

  function visit(expr: Value | null | undefined, depth = 0): void {
    if (!expr || depth > 64 || creates.length >= MAX_UPCOMING) return
    const child = (value: Value) => visit(value, depth + 1)
    switch (expr.type) {
      case 'AwaitExpression':
        return child(expr.argument)
      case 'AssignmentExpression':
        if (expr.operator === '=') child(expr.right)
        return
      case 'MemberExpression':
        if (expr.object.type !== 'Super') child(expr.object)
        return
      case 'ArrayExpression':
        for (const e of expr.elements) if (e && e.type !== 'SpreadElement') child(e)
        return
      case 'ObjectExpression':
        for (const p of expr.properties) if (p.type === 'Property' && p.kind === 'init') child(p.value)
        return
      case 'SequenceExpression':
        for (const e of expr.expressions) child(e)
        return
      case 'CallExpression': {
        if (expr.optional || expr.callee.type === 'Super') return
        child(expr.callee)
        for (const arg of expr.arguments) if (arg.type !== 'SpreadElement') child(arg)
        const m = expr.callee
        if (m.type !== 'MemberExpression' || m.optional || m.computed || m.property.type !== 'Identifier') return
        const arg = expr.arguments[0]
        if (m.property.name === 'map' && m.object.type !== 'Super' && arg?.type === 'ArrowFunctionExpression') {
          repeat(arg, count(m.object), arg.params, depth + 1)
          return
        }
        if (m.object.type !== 'Identifier' || m.object.name !== 'tools' || !writes.has(m.property.name)) return
        const action = write(m.property.name, expr, length, literals, unsafeSpreads)
        if (action?.frameId) frameId = action.frameId
        if (action?.create && creates.length < MAX_UPCOMING) creates.push(action.create)
      }
    }
  }

  // Inspect a loop once, then repeat only the public placement data. Stop
  // at branches, unknown bindings, early exits and dynamic list lengths.
  function repeat(body: Statement | ArrowFunctionExpression, times: number, params: Pattern[], depth = 0) {
    if (!times || depth > 64 || !params.every(safeBinding)) return
    const calls: Value[] = []
    let statements: Statement[] = []
    if (body.type === 'ArrowFunctionExpression') {
      if (body.body.type === 'BlockStatement') statements = body.body.body
      else calls.push(body.body)
    } else statements = body.type === 'BlockStatement' ? body.body : [body]
    for (const s of statements) {
      if (s.type === 'ExpressionStatement') calls.push(s.expression)
      else if (s.type === 'VariableDeclaration') {
        for (const d of s.declarations) {
          if (!safeBinding(d.id)) return
          if (d.init) calls.push(d.init)
        }
      } else if (s.type === 'ReturnStatement' && s.argument) {
        calls.push(s.argument)
        break
      } else return
    }
    const start = creates.length
    for (const call of calls) visit(call, depth)
    const iteration = creates.slice(start)
    if (!iteration.length) return
    for (let i = 1; i < times && creates.length < MAX_UPCOMING; i++)
      creates.push(...iteration.slice(0, MAX_UPCOMING - creates.length))
  }

  function safeBinding(binding: Pattern | Value): boolean {
    if (binding.type === 'Identifier') return binding.name !== 'tools' && !literals.has(binding.name)
    if (binding.type === 'ArrayPattern') return binding.elements.every((e) => !e || safeBinding(e))
    if (binding.type === 'ObjectPattern')
      return binding.properties.every((p) => p.type === 'Property' && !p.computed && safeBinding(p.value))
    return false
  }

  for (const statement of program.body) {
    if (statement.type === 'ThrowStatement') break
    if (
      (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') &&
      statement.id?.name === 'tools'
    )
      return
    if (statement.type === 'VariableDeclaration') {
      for (const { id, init } of statement.declarations) {
        if (!safeBinding(id)) return
        visit(init)
        if (id.type === 'Identifier' && statement.kind === 'const' && init) literals.set(id.name, init)
      }
    } else if (statement.type === 'ExpressionStatement') {
      visit(statement.expression)
    } else if (statement.type === 'ForOfStatement' && statement.left.type === 'VariableDeclaration') {
      const binding = statement.left.declarations[0]?.id
      const list = statement.right
      const m = list.type === 'CallExpression' && !list.optional && !list.arguments.length && list.callee
      const items =
        m &&
        m.type === 'MemberExpression' &&
        !m.optional &&
        !m.computed &&
        m.property.type === 'Identifier' &&
        m.property.name === 'entries' &&
        m.object.type !== 'Super'
          ? m.object
          : list
      if (binding) repeat(statement.body, count(items), [binding])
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
        repeat(statement.body, count(end.object), [d.id])
      if (end?.type === 'Literal' && typeof end.value === 'number' && Number.isSafeInteger(end.value) && end.value > 0)
        repeat(statement.body, end.value, [d.id])
    }
  }
  if (creates.length) return { creates }
  if (frameId) return { frameId }
}

function write(
  name: string,
  call: Extract<Expression, { type: 'CallExpression' }>,
  length: number,
  literals: Map<string, Value>,
  unsafeSpreads: ReadonlySet<string>,
) {
  if (call.arguments.length !== 1) return
  const creating = name === 'create_frame' || name === 'workspace_create_frame'
  const args = call.arguments[0]
  if (args?.type !== 'ObjectExpression') {
    // A runtime configuration supplies a count but no reliable geometry.
    if (creating && args?.type !== 'SpreadElement') return { create: {} }
    return
  }
  const fields = new Map<string, Value>()
  // Read one level of plain, local options. A const object can still be
  // mutated, so any use outside a spread disqualifies it as a template.
  let spread = false
  function collect(object: Extract<Expression, { type: 'ObjectExpression' }>, outer: boolean) {
    const own = new Set<string>()
    for (const prop of object.properties) {
      if (prop.type === 'SpreadElement' && outer && creating && prop.argument.type === 'Identifier') {
        const ref = prop.argument.name
        const options = literals.get(ref)
        if (options?.type === 'ObjectExpression' && !unsafeSpreads.has(ref) && collect(options, false)) continue
      }
      if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.method) {
        if (!outer || !creating) return false
        spread = true
        fields.clear()
        continue
      }
      const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? prop.key.value : null
      if (typeof key !== 'string' || own.has(key)) return false
      own.add(key)
      const value = prop.value
      fields.set(key, value.type === 'Identifier' ? (literals.get(value.name) ?? value) : value)
    }
    return true
  }
  if (!collect(args, true)) return
  function literal(key: string) {
    const node = fields.get(key)
    if (!node || node.end > length) return
    if (node.type === 'Literal') return node.value
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0]?.value.cooked
  }
  if (creating) {
    const number = (key: string) => {
      if (fields.get(key)?.end === length) return
      const n = literal(key)
      return typeof n === 'number' && Number.isFinite(n) ? n : undefined
    }
    const page = literal('pageId')
    const html = fields.get('html')
    // Synthetic closing braces can turn a partial number into a valid
    // dimension. Wait for content or a real closing brace before placement.
    const unresolved =
      spread ||
      (args.end > length && (!html || html.end <= length)) ||
      (fields.has('pageId') && typeof page !== 'string') ||
      ((fields.has('x') || fields.has('y')) && (number('x') === undefined || number('y') === undefined))
    return {
      create: {
        ...(unresolved ? { unresolved: true as const } : {}),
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
  let kind: DraftKind | undefined
  // Acorn appends fully parsed statements even when the next statement is
  // cut in two by the stream. Keep those writes until the next sample.
  let program: Program = { type: 'Program', start: 0, end: source.length, body: [], sourceType: 'module' }
  const closers: string[] = []
  const unsafeSpreads = new Set<string>()
  let previous = ''
  const options = { ecmaVersion: 'latest', sourceType: 'module' } as const
  try {
    program = parse(source, {
      ...options,
      program,
      onToken(token) {
        const tag = token.type.label
        if (
          tag === 'name' &&
          previous !== 'const' &&
          previous !== '...' &&
          'value' in token &&
          typeof token.value === 'string'
        )
          unsafeSpreads.add(token.value)
        previous = tag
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
  const write = target(program, source.length, unsafeSpreads)
  if (write) return { ...write, kind: kind ?? ('creates' in write ? ('creating' as const) : ('changes' as const)) }
  if (kind) return { kind }
}
