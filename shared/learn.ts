import type { BrandApplication, ResourceVersion } from './tondoResources.ts'

export function isLearnPath(path: string) {
  return /^\/learn(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?\/?$/.test(path)
}

export type LearnScope = 'organization' | 'platform'

// Reuse the same course/module names to group lessons. Lower order comes first.
export type LearnDraft = {
  slug: string // immutable, globally unique, lowercase kebab case. Reserve "instructor".
  scope: LearnScope
  title: string
  summary: string
  course: string
  courseOrder: number
  module: string
  moduleOrder: number
  lessonOrder: number
  whopUrl: string
  model: string
  effort: string
  settings: string
  date: string // YYYY-MM-DD
  assets: string[] // https URLs
  prompts: string[]
  expectedElements: string[]
  references: string[] // https image URLs
  criteria: string[] // manual acceptance checks
  template: ResourceVersion | null
  brand: BrandApplication | null
}

export type LearnLesson = LearnDraft & { version: number }

export type LearnAttempt = {
  slug: string
  version: number
  canvasId: string
  checked: number[] // zero-based indices into criteria
  completed: boolean
}

export type LearnCatalog = {
  lessons: LearnLesson[]
  attempts: LearnAttempt[] // most recent accessible attempt per slug
  scopes: LearnScope[] // scopes this member can publish to
}
export type LearnEntry = {
  workspaceId: string | null
  draft: LearnDraft
  publishedVersion: number | null
  started: number // distinct learners
  completed: number
}
export type LearnDashboard = {
  entries: LearnEntry[]
  scopes: LearnScope[]
  workspaces: { id: string; name: string }[]
  providers: { templates: boolean; brands: boolean }
}
export type LearnExercise = { lesson: LearnLesson; attempt: LearnAttempt }
export type LearnSave = { draft: LearnDraft; publish: boolean }
export type LearnStart = { requestId: string; restart: boolean; version: number }
export type LearnProgress = Pick<LearnAttempt, 'checked' | 'completed'>

// Successful responses are JSON, errors are { error: string }.
export const learnApi = {
  status: '/api/tondo/learn/status', // GET { visible: boolean }
  catalog: '/api/tondo/learn', // GET LearnCatalog (also used for /learn/:slug)
  instructor: '/api/tondo/learn/instructor', // GET LearnDashboard, POST LearnSave -> LearnEntry
  start: (slug: string) => `/api/tondo/learn/start/${encodeURIComponent(slug)}`, // POST LearnStart -> LearnAttempt
  canvas: (id: string) => `/api/tondo/learn/canvas/${encodeURIComponent(id)}`, // GET LearnExercise | null, PATCH LearnProgress -> LearnAttempt
} as const
