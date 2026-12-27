import { createHash } from 'node:crypto'
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm'
import type { LearnAttempt, LearnExercise, LearnLesson, LearnStart } from '../../../shared/learn.ts'
import { canvasesHeld, hasDurableCanvasAccess } from '../../access.ts'
import { deleteCanvas } from '../../actions/canvases.ts'
import { newCanvasHome } from '../../canvasPlacement.ts'
import { db } from '../../db/index.ts'
import { canvasMembers, canvases, whopShared } from '../../db/schema.ts'
import { store } from '../../store.ts'
import type { CatalogMember, ResourceCatalog } from '../catalog.ts'
import { type Reader, refuse, visibleTo } from './access.ts'
import { progressInput } from './input.ts'
import { checkPins, published } from './lessons.ts'
import { learnAttempts as attempts, learnLessons as lessons, learnVersions as versions } from './schema.ts'

function destination({ userId, workspaceId }: CatalogMember) {
  return and(
    eq(canvases.ownerId, userId),
    workspaceId ? eq(canvases.workspaceId, workspaceId) : isNull(canvases.workspaceId),
  )
}

function mine({ userId, workspaceId }: CatalogMember) {
  return and(eq(attempts.userId, userId), eq(attempts.destination, workspaceId ?? ''))
}

const progress = {
  slug: attempts.slug,
  version: attempts.version,
  checked: attempts.checked,
  completed: attempts.completed,
}

export async function latest(reader: Reader, slug?: string): Promise<LearnAttempt[]> {
  const rows = await db
    .selectDistinctOn([attempts.slug], { ...progress, canvasId: canvases.id })
    .from(attempts)
    .innerJoin(lessons, eq(lessons.slug, attempts.slug))
    .innerJoin(canvases, eq(canvases.id, attempts.canvasId))
    .where(
      and(
        mine(reader.member),
        visibleTo(reader),
        destination(reader.member),
        slug ? eq(attempts.slug, slug) : undefined,
      ),
    )
    .orderBy(attempts.slug, desc(attempts.id))
  const held = await canvasesHeld(
    reader.member.userId,
    rows.map((row) => row.canvasId),
  )
  return rows.filter((row) => held.has(row.canvasId))
}

export async function exercise(reader: Reader, canvasId: string): Promise<LearnExercise | null> {
  const [row] = await db
    .select({ ...progress, content: versions.content })
    .from(attempts)
    .innerJoin(lessons, eq(lessons.slug, attempts.slug))
    .innerJoin(versions, and(eq(versions.slug, attempts.slug), eq(versions.version, attempts.version)))
    .innerJoin(canvases, eq(canvases.id, attempts.canvasId))
    .where(and(eq(attempts.canvasId, canvasId), mine(reader.member), visibleTo(reader), destination(reader.member)))
  if (!row || !(await hasDurableCanvasAccess(reader.member.userId, { id: canvasId }))) return null
  const { content, ...state } = row
  return { lesson: { ...content, version: state.version }, attempt: { ...state, canvasId } }
}

export async function update(reader: Reader, canvasId: string, body: unknown): Promise<LearnAttempt> {
  const found = await exercise(reader, canvasId)
  if (!found) refuse(404, 'Exercise unavailable.')
  const change = progressInput(body, found.lesson.criteria.length)
  const [saved] = await db
    .update(attempts)
    .set(change)
    .where(and(mine(reader.member), eq(attempts.canvasId, canvasId)))
    .returning(progress)
  if (!saved) refuse(404, 'Exercise unavailable.')
  return { ...saved, canvasId }
}

async function verifyCopy(member: CatalogMember, canvasId: string) {
  const [copy] = await db
    .select({ id: canvases.id })
    .from(canvases)
    .leftJoin(whopShared, eq(whopShared.canvasId, canvases.id))
    .leftJoin(canvasMembers, eq(canvasMembers.canvasId, canvases.id))
    .where(
      and(
        eq(canvases.id, canvasId),
        destination(member),
        isNull(whopShared.canvasId),
        isNull(canvasMembers.canvasId),
        isNull(canvases.publishedAt),
        or(isNull(canvases.linkAccess), eq(canvases.linkAccess, 'none')),
      ),
    )
  if (!copy || !(await hasDurableCanvasAccess(member.userId, copy))) refuse(409, 'Private exercise canvas unavailable.')
}

async function createCopy(catalog: ResourceCatalog, member: CatalogMember, lesson: LearnLesson, requestId: string) {
  const { template, brand, title: name } = lesson
  const home = newCanvasHome(member.userId, member.workspaceId ?? undefined)
  if ('status' in home) refuse(home.status, home.error)
  // On independent installs workspace canvases are shared with the team.
  if ((home.workspaceId ?? null) !== member.workspaceId) refuse(403, 'Your workspace does not allow private canvases.')
  await checkPins(catalog, member, lesson)
  if (template) {
    if (!catalog.templates) refuse(409, 'Template unavailable.')
    const { canvasId } = await catalog.templates.instantiate(member, {
      template,
      name,
      requestId,
      ...(brand ? { brand } : {}),
    })
    await verifyCopy(member, canvasId)
    return canvasId
  }
  const canvas = await store.createStoredCanvas(name, member.userId, home.workspaceId)
  try {
    await verifyCopy(member, canvas.id)
    if (brand) {
      if (!catalog.brands) refuse(409, 'Brand unavailable.')
      await catalog.brands.apply(member, canvas.id, brand)
      await verifyCopy(member, canvas.id)
    }
    return canvas.id
  } catch (error) {
    await deleteCanvas(canvas.id)
    throw error
  }
}

// Queue simultaneous clicks in this server. The pending index also guards
// against a second server creating a copy during provider I/O. Never hold a
// transaction over that I/O (the store and catalog use the same database).
const starting = new Map<string, Promise<LearnAttempt>>()

export async function start(reader: Reader, catalog: ResourceCatalog, slug: string, input: LearnStart) {
  const { userId, workspaceId } = reader.member
  const key = JSON.stringify([userId, workspaceId, slug])
  const run = () => launch(reader, catalog, slug, input, key)
  const pending = starting.get(key)
  const task = pending ? pending.then(run, run) : run()
  starting.set(key, task)
  try {
    return await task
  } finally {
    if (starting.get(key) === task) starting.delete(key)
  }
}

async function launch(
  reader: Reader,
  catalog: ResourceCatalog,
  slug: string,
  input: LearnStart,
  key: string,
): Promise<LearnAttempt> {
  const { member } = reader
  const [lesson] = await published(reader, slug)
  if (!lesson) refuse(404, 'Lesson unavailable.')
  const requestKey = createHash('sha256')
    .update(JSON.stringify(['learn', key, input.version, input.requestId]))
    .digest('hex')
  const [prior] = await db
    .select({ canvasId: attempts.canvasId })
    .from(attempts)
    .where(and(mine(member), eq(attempts.requestKey, requestKey)))
  if (prior?.canvasId) {
    const found = await exercise(reader, prior.canvasId)
    if (!found) refuse(409, 'The previous exercise canvas is no longer available.')
    return found.attempt
  }
  if (input.version !== lesson.version) refuse(409, 'A new lesson version is available. Refresh before starting.')
  // Recover reservations interrupted by a server crash.
  await db
    .delete(attempts)
    .where(
      and(
        mine(member),
        eq(attempts.slug, slug),
        isNull(attempts.canvasId),
        lt(attempts.startedAt, Date.now() - 10 * 60_000),
      ),
    )
  const [pending] = await db
    .insert(attempts)
    .values({
      userId: member.userId,
      destination: member.workspaceId ?? '',
      slug,
      version: lesson.version,
      requestKey,
      startedAt: Date.now(),
    })
    .onConflictDoNothing()
    .returning({ id: attempts.id })
  if (!pending) refuse(409, 'This exercise is already starting. Try again shortly.')
  let created = false
  try {
    // Check after taking the reservation. Another server may have completed
    // the learner's first start while this one was validating the request.
    if (!input.restart) {
      const [current] = await latest(reader, slug)
      if (current) return current
    }
    const canvasId = await createCopy(catalog, member, lesson, requestKey)
    const [saved] = await db.update(attempts).set({ canvasId }).where(eq(attempts.id, pending.id)).returning(progress)
    if (!saved) refuse(409, 'This exercise start expired. Please retry.')
    created = true
    return { ...saved, canvasId }
  } finally {
    if (!created) await db.delete(attempts).where(and(eq(attempts.id, pending.id), isNull(attempts.canvasId)))
  }
}
