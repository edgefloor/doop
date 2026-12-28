import { createHash, createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { BrandDecisions, BrandReview } from '../../../shared/brands.ts'
import { activeComponents, stableJson } from '../../../shared/components.ts'
import type { TokenResult } from '../../../shared/designTokens.ts'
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
import { BrandError, StaleBrandReview } from './errors.ts'
import { brandAssetRefs, brandLinks } from './schema.ts'
import { planTokens } from './tokenPlan.ts'

const guideName = 'brand-kit'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

async function prepare(
  member: CatalogMember,
  canvasId: string,
  application: BrandApplication,
  decisions: BrandDecisions = {},
) {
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
  const otherChanges: BrandReview['otherChanges'] = []
  const otherConflicts: BrandReview['otherConflicts'] = []
  const changes: string[] = []
  const conflicts: string[] = []
  const mode = application.mode
  if (mode === 'linked' && (link?.kitId !== kit.id || link.version !== kit.version)) {
    otherChanges.push({ kind: 'link' })
    changes.push(`Link ${kit.name} v${kit.version}`)
  }
  if (mode === 'copy' && link) {
    otherChanges.push({ kind: 'detach' })
    changes.push('Detach the current brand link')
  }
  if (guide?.markdown !== markdown) {
    otherChanges.push({ kind: 'guide', logos: kit.content.logos.length, assets: kit.content.assets.length })
    changes.push(
      `Write brand guidelines for ${kit.name} v${kit.version} · ${kit.content.logos.length} logos, ${kit.content.assets.length} assets`,
    )
    if (link ? !guide || digest(guide.markdown) !== link.guideHash : guide) {
      otherConflicts.push({ kind: 'guideConflict' })
      conflicts.push('The brand guide has local changes')
    }
  }
  const canResolve = mode === 'linked' && link?.kitId === kit.id && link.version !== kit.version
  const tokens = planTokens(live, themes, base, desired, canResolve, decisions)
  const componentChanges: string[] = []
  const componentConflicts: string[] = []
  otherConflicts.push(...tokens.otherConflicts)
  const jobs = components.map((input) => {
    const tracked = link?.components.find((c) => c.name === input.name)
    const actual = defs.find((d) => d.name.toLowerCase() === input.name.toLowerCase())
    if (tracked ? actual?.id !== tracked.id || actual.rev !== tracked.rev || actual.name !== tracked.name : actual) {
      otherConflicts.push({ kind: 'componentConflict', name: input.name })
      componentConflicts.push(`Component “${input.name}” exists or has local changes`)
    }
    const changed =
      !tracked ||
      previous?.content.components.find((c) => c.name === input.name)?.html !==
        kit.content.components.find((c) => c.name === input.name)?.html
    if (changed) {
      otherChanges.push({ kind: tracked ? 'updateComponent' : 'addComponent', name: input.name })
      componentChanges.push(`${tracked ? 'Update' : 'Add'} component “${input.name}”`)
    }
    return { input, tracked, changed }
  })
  for (const old of link?.components ?? []) {
    if (components.some((c) => c.name === old.name)) continue
    otherChanges.push({ kind: 'keepComponent', name: old.name })
    componentChanges.push(`Keep “${old.name}” as a local component`)
  }
  // Bind the review to the caller, destination, pinned publication and
  // current design system. Recompute it after any slow asset I/O.
  const basis = createHmac('sha256', env.BETTER_AUTH_SECRET)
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
  const review: BrandReview = {
    basis,
    previous: link ? { id: link.kitId, version: link.version } : undefined,
    reviewToken: Object.keys(decisions).length
      ? createHmac('sha256', env.BETTER_AUTH_SECRET)
          .update(stableJson({ domain: 'brand-decisions', basis, decisions }))
          .digest('base64url')
      : basis,
    changes: [...changes, ...tokens.changes, ...componentChanges],
    conflicts: [...conflicts, ...tokens.conflicts, ...componentConflicts],
    tokenChanges: tokens.tokenChanges,
    otherChanges,
    otherConflicts,
  }
  return { review, person, kit, link, files, markdown, create: tokens.create, edits: tokens.edits, jobs }
}

export async function review(
  member: CatalogMember,
  canvasId: string,
  application: BrandApplication,
  decisions?: BrandDecisions,
) {
  return (await prepare(member, canvasId, application, decisions)).review
}

function checkResults(batch: { results: TokenResult[] } | undefined) {
  const problem = batch?.results.find((result) => result.result === 'error')
  if (!batch || problem) throw new BrandError(409, problem?.message ?? 'Canvas unavailable')
}

async function write(canvasId: string, mode: BrandApplication['mode'], plan: Awaited<ReturnType<typeof prepare>>) {
  const { person, kit, files, markdown, create, edits, jobs } = plan
  const actor = resolveActor({ kind: 'user', name: person.name })
  try {
    if (!setGuideline(canvasId, guideName, markdown, actor, undefined, kit.name))
      throw new BrandError(404, 'Canvas unavailable')
  } catch (error) {
    if (error instanceof Error && error.message.includes('design guides')) throw new BrandError(409, error.message)
    throw error
  }
  if (create.length) checkResults(await runCanvasWrite(canvasId, { type: 'create-tokens', tokens: create, actor }))
  if (edits.length) checkResults(await runCanvasWrite(canvasId, { type: 'set-tokens', edits, actor }))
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

async function commit(
  member: CatalogMember,
  canvasId: string,
  application: BrandApplication,
  token?: string,
  decisions?: BrandDecisions,
) {
  if (applying.has(canvasId)) throw new BrandError(409, 'Another brand change is in progress')
  applying.add(canvasId)
  try {
    let plan = await prepare(member, canvasId, application, decisions)
    if (token === undefined && plan.link) throw new BrandError(409, 'Review the linked kit before changing it')
    if (token !== undefined && plan.review.reviewToken !== token) throw new StaleBrandReview()
    if (plan.review.conflicts.length) throw new BrandError(409, plan.review.conflicts.join('\n'))
    return await store.withCanvas(canvasId, async (canvas) => {
      if (!canvas) throw new BrandError(404, 'Canvas unavailable')
      await store.loadRevisions(canvasId)
      await plan.files.materialize(member.userId, plan.person.name)
      const before = plan.review.reviewToken
      plan = await prepare(member, canvasId, application, decisions)
      if (plan.review.reviewToken !== before) throw new StaleBrandReview()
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
  decisions?: BrandDecisions,
) {
  if (!reviewToken) throw new BrandError(409, 'Review this change first')
  return commit(member, canvasId, application, reviewToken, decisions)
}
