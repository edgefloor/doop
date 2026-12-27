import { createHash, createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { BrandReview } from '../../../shared/brands.ts'
import { activeComponents, stableJson } from '../../../shared/components.ts'
import {
  MAX_TOKEN_THEMES,
  MAX_TOKENS,
  type DesignTokenInput,
  type TokenEdit,
  type TokenResult,
} from '../../../shared/designTokens.ts'
import type { BrandApplication } from '../../../shared/tondoResources.ts'
import { resolveActor, setGuideline } from '../../actions.ts'
import { runCanvasWrite } from '../../canvasWrites.ts'
import { ComponentError } from '../../componentActions.ts'
import { db } from '../../db/index.ts'
import { env } from '../../env.ts'
import { transaction } from '../../journal.ts'
import { store } from '../../store.ts'
import type { CatalogMember } from '../catalog.ts'
import { kitImages } from './assets.ts'
import { checkMember, checkCanvas, currentLink, snapshot } from './catalog.ts'
import { brandComponents, brandGuide, brandTokens } from './content.ts'
import { BrandError } from './errors.ts'
import { brandAssetRefs, brandLinks } from './schema.ts'

const guideName = 'brand-kit'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

function same(a: DesignTokenInput | undefined, b: DesignTokenInput | undefined) {
  return a?.value === b?.value && a?.type === b?.type && stableJson(a?.themes ?? {}) === stableJson(b?.themes ?? {})
}

async function prepare(member: CatalogMember, canvasId: string, application: BrandApplication) {
  const person = await checkMember(member)
  const kit = await snapshot(member, application.kit)
  const canvas = await checkCanvas(member, canvasId, true)
  // Actor commands commit independently and cannot roll back a multi-command
  // application together with its SQL link and server-side guide.
  if (canvas.frameStore === 'actor') throw new BrandError(409, 'Brand application needs a server-backed canvas')
  const link = await currentLink(canvasId)
  const previous = link && (await snapshot(member, { id: link.kitId, version: link.version }))
  const files = await kitImages(kit.content, canvasId)
  const markdown = brandGuide(kit, files.urls)
  const desired = brandTokens(kit.content)
  const base = previous ? brandTokens(previous.content) : []
  const components = brandComponents(kit.content, files.urls)
  const guide = store.getGuidelines(canvasId).find((doc) => doc.name === guideName)
  const live = store.getTokens(canvasId)
  const themes = store.getTokenThemes(canvasId)
  const defs = activeComponents(canvas.components)
  const changes: string[] = []
  const conflicts: string[] = []
  const create: DesignTokenInput[] = []
  const edit: TokenEdit[] = []
  const remove: TokenEdit[] = []
  const mode = application.mode
  if (mode === 'linked' && (link?.kitId !== kit.id || link.version !== kit.version))
    changes.push(`Link ${kit.name} v${kit.version}`)
  if (mode === 'copy' && link) changes.push('Detach the current brand link')
  if (guide?.markdown !== markdown) {
    changes.push(
      `Write brand guidelines for ${kit.name} v${kit.version} · ${kit.content.logos.length} logos, ${kit.content.assets.length} assets`,
    )
    if (link ? !guide || digest(guide.markdown) !== link.guideHash : guide)
      conflicts.push('The brand guide has local changes')
  }
  for (const token of desired) {
    const { name, type, value } = token
    const actual = live.find((t) => t.name === name)
    if (same(token, actual)) continue
    const prior = base.find((t) => t.name === name)
    if (!same(prior, actual)) conflicts.push(`${name} has a local value (${actual?.value ?? 'removed'})`)
    if (actual) {
      const overrides: Record<string, string | null> = { ...token.themes }
      for (const key of Object.keys(actual.themes ?? {})) {
        if (Object.hasOwn(overrides, key)) continue
        overrides[key] = null
        changes.push(`Remove ${name} override for ${key}`)
      }
      edit.push({ name, type, value, themes: overrides })
      if (actual.value !== value) changes.push(`${name} · ${actual.value} → ${value}`)
      if (actual.type !== type) changes.push(`${name} · ${actual.type} → ${type}`)
    } else {
      create.push(token)
      changes.push(`Add ${name} · ${value}`)
    }
    for (const [theme, override] of Object.entries(token.themes ?? {})) {
      if (actual?.themes?.[theme] !== override) changes.push(`${name} (${theme}) → ${override}`)
    }
  }
  // Release dependants before the tokens they alias. Keep unrelated canvas
  // tokens, themes, components and guides independent of the link.
  for (const old of base.reverse()) {
    if (desired.some((t) => t.name === old.name)) continue
    const actual = live.find((t) => t.name === old.name)
    if (!actual) continue
    if (!same(old, actual)) conflicts.push(`${old.name} has local changes`)
    changes.push(`Remove ${old.name}`)
    remove.push({ name: old.name, delete: true })
  }
  if (live.length + create.length > MAX_TOKENS) conflicts.push('This would exceed the canvas token limit')
  if (new Set([...themes, ...desired.flatMap((t) => Object.keys(t.themes ?? {}))]).size > MAX_TOKEN_THEMES)
    conflicts.push('This would exceed the canvas theme limit')
  const jobs = components.map((input) => {
    const tracked = link?.components.find((c) => c.name === input.name)
    const actual = defs.find((d) => d.name.toLowerCase() === input.name.toLowerCase())
    if (tracked ? actual?.id !== tracked.id || actual.rev !== tracked.rev || actual.name !== tracked.name : actual)
      conflicts.push(`Component “${input.name}” exists or has local changes`)
    const changed =
      !tracked ||
      previous?.content.components.find((c) => c.name === input.name)?.html !==
        kit.content.components.find((c) => c.name === input.name)?.html
    if (changed) changes.push(`${tracked ? 'Update' : 'Add'} component “${input.name}”`)
    return { input, tracked, changed }
  })
  for (const old of link?.components ?? []) {
    if (!components.some((c) => c.name === old.name)) changes.push(`Keep “${old.name}” as a local component`)
  }
  // Bind the review to the caller, destination, pinned publication and
  // current design system. Recompute it after any slow asset I/O.
  const reviewToken = createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(
      stableJson({
        domain: 'brand-review',
        member,
        canvasId,
        kit: [kit.id, kit.version],
        mode,
        link,
        canvasVersion: canvas.updatedAt,
        guide,
        live,
        themes,
        components: defs.map(({ id, name, rev }) => ({ id, name, rev })),
      }),
    )
    .digest('base64url')
  const review: BrandReview = { reviewToken, changes, conflicts }
  return { review, person, kit, link, files, markdown, create, edit, remove, jobs }
}

export async function review(member: CatalogMember, canvasId: string, application: BrandApplication) {
  return (await prepare(member, canvasId, application)).review
}

function checkResults(batch: { results: TokenResult[] } | undefined) {
  const problem = batch?.results.find((result) => result.result === 'error')
  if (!batch || problem) throw new BrandError(409, problem?.message ?? 'Canvas unavailable')
}

async function write(canvasId: string, mode: BrandApplication['mode'], plan: Awaited<ReturnType<typeof prepare>>) {
  const { person, kit, files, markdown, create, edit, remove, jobs } = plan
  const actor = resolveActor({ kind: 'user', name: person.name })
  try {
    if (!setGuideline(canvasId, guideName, markdown, actor, undefined, kit.name))
      throw new BrandError(404, 'Canvas unavailable')
  } catch (error) {
    if (error instanceof Error && error.message.includes('design guides')) throw new BrandError(409, error.message)
    throw error
  }
  if (create.length) checkResults(await runCanvasWrite(canvasId, { type: 'create-tokens', tokens: create, actor }))
  if (edit.length || remove.length)
    checkResults(await runCanvasWrite(canvasId, { type: 'set-tokens', edits: [...edit, ...remove], actor }))
  const components: (typeof brandLinks.$inferInsert)['components'] = []
  for (const { input, tracked, changed } of jobs) {
    if (tracked && !changed) {
      components.push(tracked)
      continue
    }
    const { component } = tracked
      ? await runCanvasWrite(canvasId, {
          type: 'update-component',
          component: tracked.id,
          input: { ...input, expectedName: tracked.name, expectedRev: tracked.rev },
          actor,
        })
      : await runCanvasWrite(canvasId, { type: 'create-component', from: { kind: 'html', ...input }, actor })
    components.push({ name: component.name, id: component.id, rev: component.rev })
  }
  await db.transaction(async (tx) => {
    if (files.copyIds.length)
      await tx
        .insert(brandAssetRefs)
        .values(files.copyIds.map((assetId) => ({ assetId, resourceId: canvasId, version: 0 })))
        .onConflictDoNothing()
    if (mode === 'copy') {
      await tx.delete(brandLinks).where(eq(brandLinks.canvasId, canvasId))
      return
    }
    const values = { kitId: kit.id, version: kit.version, guideHash: digest(markdown), components }
    await tx
      .insert(brandLinks)
      .values({ canvasId, ...values })
      .onConflictDoUpdate({ target: brandLinks.canvasId, set: values })
  })
}

const applying = new Set<string>()

async function commit(member: CatalogMember, canvasId: string, application: BrandApplication, token?: string) {
  if (applying.has(canvasId)) throw new BrandError(409, 'Another brand change is in progress')
  applying.add(canvasId)
  try {
    let plan = await prepare(member, canvasId, application)
    if (token === undefined && plan.link) throw new BrandError(409, 'Review the linked kit before changing it')
    if (token !== undefined && plan.review.reviewToken !== token)
      throw new BrandError(409, 'The canvas changed. Review again.')
    if (plan.review.conflicts.length) throw new BrandError(409, plan.review.conflicts.join('\n'))
    return await store.withCanvas(canvasId, async (canvas) => {
      if (!canvas) throw new BrandError(404, 'Canvas unavailable')
      await store.loadRevisions(canvasId)
      await plan.files.materialize(member.userId, plan.person.name)
      const before = plan.review.reviewToken
      plan = await prepare(member, canvasId, application)
      if (plan.review.reviewToken !== before) throw new BrandError(409, 'The canvas changed. Review again.')
      await transaction(() => write(canvasId, application.mode, plan))
    })
  } catch (error) {
    if (error instanceof ComponentError) throw new BrandError(409, error.message)
    throw error
  } finally {
    applying.delete(canvasId)
  }
}

export function apply(member: CatalogMember, canvasId: string, application: BrandApplication) {
  return commit(member, canvasId, application)
}

export function applyReviewed(
  member: CatalogMember,
  canvasId: string,
  application: BrandApplication,
  reviewToken: string,
) {
  if (!reviewToken) throw new BrandError(409, 'Review this change first')
  return commit(member, canvasId, application, reviewToken)
}
