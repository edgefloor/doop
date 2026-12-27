import { and, countDistinct, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { LearnDraft, LearnEntry, LearnLesson, LearnSave } from '../../../shared/learn.ts'
import type { ResourceChoice, ResourceVersion } from '../../../shared/tondoResources.ts'
import { db } from '../../db/index.ts'
import type { CatalogMember, ResourceCatalog } from '../catalog.ts'
import { type Reader, refuse, visibleTo } from './access.ts'
import { learnAttempts as attempts, learnLessons as lessons, learnVersions as versions } from './schema.ts'

export async function checkPins(catalog: ResourceCatalog, member: CatalogMember, draft: LearnDraft) {
  function allowed(pin: ResourceVersion, choices: ResourceChoice[] | undefined) {
    return choices?.some(
      (c) =>
        c.id === pin.id &&
        c.version === pin.version &&
        (c.visibility === 'platform' ||
          (member.workspaceId !== null && draft.scope === 'organization' && c.visibility === 'organization')),
    )
  }
  if (draft.template && !allowed(draft.template, await catalog.templates?.versions(member)))
    refuse(409, 'This template version is unavailable for this lesson.')
  if (draft.brand && !allowed(draft.brand.kit, await catalog.brands?.versions(member)))
    refuse(409, 'This brand version is unavailable for this lesson.')
}

function order(a: LearnDraft, b: LearnDraft) {
  return (
    a.courseOrder - b.courseOrder ||
    a.course.localeCompare(b.course) ||
    a.moduleOrder - b.moduleOrder ||
    a.module.localeCompare(b.module) ||
    a.lessonOrder - b.lessonOrder ||
    a.slug.localeCompare(b.slug)
  )
}

export async function published(reader: Reader, slug?: string): Promise<LearnLesson[]> {
  const rows = await db
    .select({ content: versions.content, version: versions.version })
    .from(lessons)
    .innerJoin(versions, and(eq(versions.slug, lessons.slug), eq(versions.version, lessons.publishedVersion)))
    .where(and(visibleTo(reader), slug === undefined ? undefined : eq(lessons.slug, slug)))
  return rows.map(({ content, version }) => ({ ...content, version })).sort(order)
}

export async function visible(reader: Reader) {
  if (reader.scopes.length) return true
  const [lesson] = await db
    .select({ slug: lessons.slug })
    .from(lessons)
    .where(and(visibleTo(reader), isNotNull(lessons.publishedVersion)))
    .limit(1)
  return !!lesson
}

export async function entries(reader: Reader, slug?: string): Promise<LearnEntry[]> {
  if (!reader.scopes.length) refuse(403, 'Instructor access required.')
  const rows = await db
    .select({
      workspaceId: lessons.workspaceId,
      draft: lessons.draft,
      publishedVersion: lessons.publishedVersion,
      started: countDistinct(attempts.userId),
      completed: sql<number>`count(distinct ${attempts.userId}) filter (where ${attempts.completed})`.mapWith(Number),
    })
    .from(lessons)
    .leftJoin(attempts, and(eq(attempts.slug, lessons.slug), isNotNull(attempts.canvasId)))
    .where(and(visibleTo(reader, true), slug === undefined ? undefined : eq(lessons.slug, slug)))
    .groupBy(lessons.slug)
  return rows.sort((a, b) => order(a.draft, b.draft))
}

export async function save(reader: Reader, catalog: ResourceCatalog, { draft, publish }: LearnSave) {
  if (!reader.scopes.includes(draft.scope)) refuse(403, 'You cannot publish to this audience.')
  const { slug } = draft
  const [existing] = await db
    .select({ workspaceId: lessons.workspaceId })
    .from(lessons)
    .where(and(eq(lessons.slug, slug), visibleTo(reader, true)))
  if (draft.scope === 'organization' && !existing && reader.teaching.length !== 1)
    refuse(400, 'Choose a workspace for the new lesson.')
  const workspaceId = draft.scope === 'platform' ? null : (existing?.workspaceId ?? reader.teaching[0]!.id)
  if (existing && existing.workspaceId !== workspaceId) refuse(409, 'A lesson cannot change audiences.')
  await checkPins(catalog, reader.member, draft)
  const publishedVersion = await db.transaction(async (tx) => {
    // Update only the same audience. Concurrent publications serialize on the
    // slug, so every inserted snapshot gets a distinct version.
    const [saved] = await tx
      .insert(lessons)
      .values({ slug, workspaceId, draft })
      .onConflictDoUpdate({
        target: lessons.slug,
        set: { draft },
        setWhere: workspaceId === null ? isNull(lessons.workspaceId) : eq(lessons.workspaceId, workspaceId),
      })
      .returning({ version: lessons.publishedVersion })
    if (!saved) refuse(409, 'This lesson slug is already in use.')
    if (!publish) return saved.version
    const version = (saved.version ?? 0) + 1
    await tx.insert(versions).values({ slug, version, content: draft })
    await tx.update(lessons).set({ publishedVersion: version }).where(eq(lessons.slug, slug))
    return version
  })
  const [counts] = await entries(reader, slug)
  if (!counts) refuse(404, 'Lesson unavailable.')
  return { ...counts, draft, publishedVersion }
}
