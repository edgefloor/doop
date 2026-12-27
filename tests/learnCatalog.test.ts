import { expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../server/db/index.ts'
import { canvases } from '../server/db/schema.ts'
import { store } from '../server/store.ts'
import { runOperation } from '../server/workBudget.ts'
import type { ResourceCatalog, TemplateCatalog } from '../server/tondo/catalog.ts'
import type { Reader } from '../server/tondo/learn/access.ts'
import { start } from '../server/tondo/learn/attempts.ts'
import { save } from '../server/tondo/learn/lessons.ts'
import type { LearnDraft } from '../shared/learn.ts'

vi.mock('../server/db/index.ts', async () => {
  const { migratedPglite } = await import('./support/pgliteSnapshot.ts')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(await migratedPglite(), { schema }) }
})

const reader: Reader = {
  member: { userId: 'learner', workspaceId: null },
  workspaces: [],
  teaching: [],
  scopes: ['platform'],
}
const template = { id: 'template', version: 2 }
const brand = { kit: { id: 'brand', version: 3 }, mode: 'linked' } as const
const draft: LearnDraft = {
  slug: 'pinned',
  scope: 'platform',
  title: 'Fixture',
  course: 'C',
  module: 'M',
  courseOrder: 1,
  moduleOrder: 1,
  lessonOrder: 1,
  summary: '',
  model: 'test',
  date: '2026-01-01',
  effort: 'test',
  settings: '',
  whopUrl: '',
  assets: [],
  references: [],
  prompts: ['test'],
  criteria: ['test'],
  expectedElements: ['test'],
  template,
  brand,
}

function launch(catalog: ResourceCatalog, slug: string, user = reader) {
  return runOperation('learn', undefined, () =>
    start(user, catalog, slug, { requestId: 'retry', restart: true, version: 1 }),
  )
}

it('pins the exact template and brand, isolates retry keys, and checks pins again at launch', async () => {
  const instantiate = vi.fn<TemplateCatalog['instantiate']>(async (member, input) => ({
    canvasId: (await store.createStoredCanvas(input.name, member.userId)).id,
  }))
  const apply = vi.fn()
  const catalog = {
    templates: { versions: async () => [{ ...template, name: 'T', visibility: 'platform' as const }], instantiate },
    brands: { versions: async () => [{ ...brand.kit, name: 'B', visibility: 'platform' as const }], apply },
  }
  await save(reader, catalog, { draft, publish: true })
  await expect(launch({}, draft.slug)).rejects.toThrow('template version')
  const result = await launch(catalog, draft.slug)
  expect(await launch(catalog, draft.slug)).toEqual(result)
  expect(instantiate).toHaveBeenCalledTimes(1)
  expect(instantiate).toHaveBeenCalledWith(reader.member, {
    template,
    brand,
    name: draft.title,
    requestId: expect.any(String),
  })
  expect(apply).not.toHaveBeenCalled()
  await launch(catalog, draft.slug, { ...reader, member: { userId: 'other', workspaceId: null } })
  expect(instantiate.mock.calls[0]![1].requestId).not.toBe(instantiate.mock.calls[1]![1].requestId)
  instantiate.mockResolvedValueOnce({ canvasId: result.canvasId })
  await expect(
    launch(catalog, draft.slug, { ...reader, member: { userId: 'third', workspaceId: null } }),
  ).rejects.toThrow('Private exercise')
})

it('applies a brand to a blank copy and removes the failed copy before retry', async () => {
  const slug = 'blank-brand'
  const apply = vi.fn().mockRejectedValueOnce(new Error('application refused')).mockResolvedValue(undefined)
  const catalog: ResourceCatalog = {
    brands: { versions: async () => [{ ...brand.kit, name: 'B', visibility: 'platform' }], apply },
  }
  await save(reader, catalog, { draft: { ...draft, slug, template: null }, publish: true })
  await expect(launch(catalog, slug)).rejects.toThrow('application refused')
  const first = apply.mock.calls[0]![1]
  expect(await db.select().from(canvases).where(eq(canvases.id, first))).toEqual([])
  const result = await launch(catalog, slug)
  expect(apply).toHaveBeenLastCalledWith(reader.member, result.canvasId, brand)
})

it('blocks broader audiences than the named version allows', async () => {
  const catalog: ResourceCatalog = {
    templates: {
      instantiate: vi.fn(),
      versions: async () => [
        { ...template, name: 'personal', visibility: 'personal' },
        { ...template, name: 'team', visibility: 'organization' },
        { ...template, version: 99, name: 'latest', visibility: 'platform' },
      ],
    },
  }
  await expect(save(reader, catalog, { draft, publish: true })).rejects.toThrow('template version')
})
