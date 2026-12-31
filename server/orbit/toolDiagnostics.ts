import { tokenizer } from 'acorn'
import { MAX_PROTOTYPE_STEPS } from '../renderLimits.ts'
import type { z } from 'zod'
import type Anthropic from '@anthropic-ai/sdk'

export type ToolFailure =
  | import('../prototypeCheck.ts').PrototypeFailure
  | {
      stage: 'validation' | 'execution' | 'aborted'
      step?: number
      field?: string
      code?: string
      limit?: number
    }

export function validationFailure(name: string, fields: object, issue: z.core.$ZodIssue): ToolFailure {
  // Zod paths can include arbitrary dictionary keys supplied by the caller.
  const [key, index, field] = issue.path
  const step = name === 'test_prototype' && key === 'steps' && typeof index === 'number' ? index + 1 : undefined
  const property = typeof key === 'string' && Object.hasOwn(fields, key) ? key : undefined
  const bound = issue.code === 'too_big' ? issue.maximum : issue.code === 'too_small' ? issue.minimum : undefined
  return {
    stage: 'validation',
    code: issue.code,
    limit: typeof bound === 'number' ? bound : undefined,
    step,
    field:
      step && typeof field === 'string' && ['selector', 'frame_id', 'action', 'value'].includes(field)
        ? field
        : property,
  }
}

// Use trusted declaration keys only. Values outside this small set are
// represented by type and size, including URLs, HTML, shell input and paths.
const numeric = new Set(['width', 'height', 'x', 'y', 'scale', 'offset', 'limit', 'delay_ms', 'timeout_ms'])
function shape(value: unknown, key: string) {
  if (typeof value === 'string') return { chars: value.length }
  if (Array.isArray(value)) return { items: value.length }
  if (typeof value === 'number' && numeric.has(key) && Number.isFinite(value)) return value
  if (typeof value === 'boolean' || value === null) return value
  return typeof value
}

export function callArguments(tool: Anthropic.Tool, input: unknown, frame: (id: unknown) => number | undefined) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { invalid: typeof input }
  const args: Record<string, unknown> = {}
  const fields = tool.input_schema.properties ?? {}
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(input, key)) continue
    const value = Reflect.get(input, key)
    args[key] = key === 'frame_id' ? (frame(value) ?? shape(value, key)) : shape(value, key)
    if (tool.name === 'test_prototype' && key === 'steps' && Array.isArray(value)) {
      // Preserve action order and transitions without retaining selectors,
      // frame IDs, expected text or form contents.
      args.steps = {
        items: value.length,
        actions: value.slice(0, MAX_PROTOTYPE_STEPS).map((s) => {
          if (!s || typeof s !== 'object') return 'invalid'
          return {
            frame: frame(s.frame_id),
            action: ['click', 'fill', 'expect'].includes(s.action) ? s.action : 'invalid',
            selector: shape(s.selector, 'selector'),
            value: shape(s.value, 'value'),
          }
        }),
      }
    }
  }
  const unknown = Object.keys(input).filter((key) => !Object.hasOwn(fields, key)).length
  if (unknown) args.unknownFields = unknown
  return args
}

// A private script can contain credentials even in identifiers and comments.
// Reconstruct control flow from token kinds and approved API names only.
const syntax = new Set([
  'await',
  'of',
  'async',
  'tools',
  'Promise',
  'all',
  'Array',
  'from',
  'map',
  'entries',
  'length',
  'push',
  'store',
  'load',
  'text',
  'id',
  'width',
  'height',
  'html',
  'name',
  'frame_id',
  'pageId',
  'x',
  'y',
])
export function scriptShape(input: unknown, tools: ReadonlySet<string>) {
  if (!input || typeof input !== 'object' || !('code' in input) || typeof input.code !== 'string') return
  const names = new Map<string, number>()
  const code = input.code
  let outline = ''
  try {
    for (const token of tokenizer(code.slice(0, 49152), { ecmaVersion: 'latest', sourceType: 'module' })) {
      let label = token.type.label
      const value = 'value' in token ? token.value : undefined
      if (label === 'name' && typeof value === 'string') {
        if (!names.has(value)) names.set(value, names.size + 1)
        label = syntax.has(value) || tools.has(value) ? value : 'v' + names.get(value)
      }
      outline += ' ' + label
      if (outline.length >= 2048) return outline.slice(1, 2048) + '…'
    }
    return outline.trim() + (code.length > 49152 ? '…' : '')
  } catch {
    return outline.trim() + '…'
  }
}
