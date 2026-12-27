import { z } from 'zod'
import type { LearnProgress, LearnSave, LearnStart } from '../../../shared/learn.ts'
import { refuse } from './access.ts'

const label = z.string().trim().max(200)
const order = z.int().min(0).max(1_000_000)
const version = z.int().positive().max(2147483647)
const pin = z.strictObject({ id: label.min(1), version })
const text = z.string().trim().max(4000)
const list = z.array(text.min(1)).max(100)
const url = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  }, 'Use an HTTPS URL without embedded credentials.')
const draft = z.strictObject({
  slug: z
    .string()
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine((v) => v !== 'instructor'),
  scope: z.enum(['platform', 'organization']),
  title: label,
  summary: text,
  course: label,
  courseOrder: order,
  module: label,
  moduleOrder: order,
  lessonOrder: order,
  whopUrl: z.union([
    z.literal(''),
    url.refine((v) => URL.canParse(v) && /(^|\.)whop\.com$/.test(new URL(v).hostname), 'Use a Whop lesson URL.'),
  ]),
  model: label,
  effort: label,
  settings: text,
  date: z.union([z.literal(''), z.iso.date()]),
  assets: z.array(url).max(100),
  references: z.array(url).max(100),
  prompts: z
    .array(
      z
        .string()
        .max(32000)
        .refine((v) => !!v.trim()),
    )
    .max(50),
  expectedElements: list,
  criteria: list,
  template: pin.nullable(),
  brand: z.strictObject({ kit: pin, mode: z.enum(['linked', 'copy']) }).nullable(),
})

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  if (!result.success) {
    const issue = result.error.issues[0]!
    refuse(400, `Invalid ${issue.path.join('.') || 'request'}. ${issue.message}`)
  }
  return result.data
}

export function saveInput(body: unknown): LearnSave {
  const input = parse(z.strictObject({ draft, publish: z.boolean() }), body)
  if (input.publish) {
    const d = input.draft
    if (
      !d.title ||
      !d.course ||
      !d.module ||
      !d.date ||
      !d.model ||
      !d.effort ||
      !d.prompts.length ||
      !d.expectedElements.length ||
      !d.criteria.length
    )
      refuse(
        400,
        'Publishing requires a title, course, module, date, model, effort, prompt, expected elements and criteria.',
      )
  }
  return input
}

export function startInput(body: unknown): LearnStart {
  return parse(z.strictObject({ requestId: z.string().trim().min(1).max(160), version, restart: z.boolean() }), body)
}

export function progressInput(body: unknown, count: number): LearnProgress {
  const input = parse(
    z.strictObject({ checked: z.array(z.int().min(0).lt(count)).max(count), completed: z.boolean() }),
    body,
  )
  if (new Set(input.checked).size !== input.checked.length) refuse(400, 'Check each criterion only once.')
  if (input.completed && input.checked.length !== count)
    refuse(400, 'Check all criteria before completing this lesson.')
  return input
}
