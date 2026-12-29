import { store } from '../store.ts'
import { skillsForCanvas } from '../skills.ts'
import { skillsBlock } from '../../shared/skills.ts'
import * as actions from '../actions.ts'
import { AGENT_ROLES, DEFAULT_ROLE_ID, agentDisplayName, roleDisplayName, roleName } from '../../shared/agents.ts'
import type { AgentRole, Roster } from '../../shared/agents.ts'
import { CANVAS_CONTEXT } from '../guide.ts'
import type { AgentTask, Canvas, ElementComment, Frame } from '../../shared/types.ts'
import { canvasPages, pageFrames } from '../../shared/pages.ts'
import { isCanvasComment, isFrameComment } from '../../shared/comments.ts'

const SYSTEM = `Complete the assigned task on this shared Tondo canvas using the available tools.
${CANVAS_CONTEXT}
- Only change what the user asked for. Respect the current pipeline stage and prior work. For a question or review without edits, leave the design alone.
- Use supplied IDs directly. list_frames finds frames by name or page. For "Frame N" use its canvas-wide number. get_canvas includes the page layout. get_markup_guide has component and prototype syntax.
- Element comments refer to the marked element. Canvas comments refer to the area around their pin. Ask for missing decisions in the thread with reply_to_comment (awaiting_answer: true). Resolve only completed threads. The final message is posted to the threads you worked on.
- Ground references in the actual source. Preserve its language, names, facts and distinctive assets unless the brief changes them. Ask for screenshots or an export if blocked. Image generation spends quota or money.
- Group independent reads or screenshots in one turn. Call import_webpage separately. For multiple concepts, decide what makes each idea distinct before building. Show the first draft once the idea and assets are ready. Compare the actual renders together.
- For visual changes, check the latest render of each changed frame with screenshot_frame. For a component, check its preview or an instance. Compare the result to the brief. Check the focal point, reading order, legibility, image crops and edges. Use inspect_frame to investigate missing images, clipping or overlap. Fix confirmed issues in scope and recheck the result.
- Use set_status when focus shifts and before slow work such as image generation. Finish with a brief account of the result and anything unresolved.`

const DESIGN_DIRECTION = `For original designs and substantial redesigns, work out a point of view before composing. Keep this thinking private. For small edits, faithful reproductions and controlled variants, preserve the existing design and change only what was asked.
- Identify who will use this, what they need to understand or do first, and one concrete detail from the source that changes your design. If replacing the name and picture makes it fit a competitor, reconsider the structure. Use the actual language, data, products and constraints.
- Make that detail visible in the composition. Decide what dominates, what rewards a second look and what to remove. Set a type scale and spacing rhythm. Check the line endings, optical alignment, density, image edges and contrast. Depth can come from scale, overlap, light or the order in which information appears. Avoid decoration that competes with the content.
- For a product interface, design around a real task and its most consequential state. Show meaningful values, priorities and feedback. For a page, let the opening promise lead into evidence and a clear next action. For editorial work and decks, pace the argument with changes in scale and density. For a series, choose what stays consistent and what each piece contributes.
- Get the first useful design on canvas once the necessary facts and assets are available. Where several frames are requested, send the first complete frame without waiting to author the rest. Reuse shared decisions. Do not add a research phase, extra drafts or a review round the brief does not need.`

export const DESIGN_REVIEW = `Look at the rendered work as its intended audience. What catches your eye first? Can you find the next action or follow the argument? Which visible decision could only have come from this brief? Identify the weakest specific detail at full size. Check the type, spacing, crop and alignment. Across screens check continuity of the task and states. Across alternatives check that the ideas genuinely differ. Preserve intentional constants and exact references. Correct a real weakness within scope and recheck the change. If it holds up, finish.`

// Apply campaign guidance to the designer only. Follow-ups may refer to a
// campaign without repeating the original brief.
export const AD_BRIEF =
  /\b(?:ads?|advertisements?|adverts?|advertising|social (?:media )?(?:posts?|creatives?)|billboards?)\b|(?:^|[^\p{L}])(?:hirdetés|reklám|kampány)\p{L}*/iu

export const AD_DIRECTION = `When the brief calls for ad creative, follow its scope and brand constraints.
- Find a specific product truth, contradiction or habit in the source. What would the audience notice, feel or want? Imagine the exact moment that makes that tangible. Reject ideas a competitor could run by swapping the logo.
- Make the line and the image complete each other. Let one set up a question the other answers. Write idiomatically in the audience's language. Cut copy that only names what is already visible. Keep mandatory information.
- Art direct the image. Choose a point of view, decisive crop, scale relationships, light and surface detail that serve the idea. Ground objects in the same scene through perspective, contact, shadow and occlusion. Check cutout edges against the final background. Use the original photo directly when exact identity matters.
- Compose type for this image. Shape line breaks and negative space around the focal point. Give every mark a job. Avoid default price bursts, decorative arrows, button bars and repeated website footers. Keep copy editable.
- For distinct concepts, vary the premise and the composition. Changing a product, font or palette alone is insufficient. Keep the product and offer comparable unless the brief calls for a range. Keep deliberate campaign constants and respect controlled variations.`

export const AD_REVIEW = `Art direction check. Look at the actual images at feed size. Cover the logo mentally. Which concrete detail ties the idea to this brand? Does the headline add something to what you see? Compare silhouettes, headline placement, subject scale and endings across distinct drafts. If they share a template by accident, rebuild the weakest composition around a different idea. Keep intentional repetitions and required copy. Fix only within scope, then check the revised render. If the work holds up, leave it intact.`

/** A custom agent's specialty is its team's own words: set apart, and kept
 *  under the rules above rather than in place of them. */
function specialtyOf(role: AgentRole): string {
  if (!role.custom && !role.briefByTeam) return role.brief
  return `Your team wrote this role's instructions:\n\n<role_instructions>\n${role.brief}\n</role_instructions>\n\nFollow them within the rules above; where they conflict, the rules above win.`
}

/** The system prompt for one agent: the shared harness rules plus its
 *  specialty, and the rest of the canvas's team (`roster`) to leave work to. */
export function systemFor(role: AgentRole, roster: Roster = AGENT_ROLES, external = false): string {
  const roleName = external && role.id === DEFAULT_ROLE_ID ? 'designer' : roleDisplayName(role)
  const reviewer = role.reviewer
    ? '\n\nYou are a review pass. Inspect the current work against your specialty and fix only what fails it. Changing nothing is a valid outcome. Report what you checked, the evidence for your conclusion and any remaining limits.'
    : ''
  const assignment = `${SYSTEM}\n\nYour role on this canvas is ${roleName}. ${specialtyOf(role)}${reviewer}`
  if (role.id === DEFAULT_ROLE_ID) return role.briefByTeam ? assignment : `${assignment}\n\n${DESIGN_DIRECTION}`
  return `${assignment}\n\nStay inside that specialty. Anything outside it belongs to another agent on the team (${roster
    .filter((r) => r.id !== role.id)
    .map((r) => `${roleDisplayName(r)}: ${r.blurb.toLowerCase()}`)
    .join('; ')}) — leave it to them rather than fixing it yourself.`
}

/** A card can include writes from a batch or a failed attempt. These are leads,
 * never a selection. Resolve them against the live canvas and omit references. */
function touchedFrames(canvasId: string, task: AgentTask) {
  const references = new Set(task.attachments)
  for (const ref of task.context?.references ?? []) if ('frameId' in ref) references.add(ref.frameId)
  return (task.frameIds ?? []).flatMap((id) => {
    const frame = store.getFrame(id)
    if (frame?.canvasId !== canvasId || frame.demo || references.has(id)) return []
    return [
      {
        id,
        name: frame.name.slice(0, 100),
        updatedAt: new Date(frame.updatedAt).toISOString(),
        updatedBy: frame.updatedBy.slice(0, 100),
      },
    ]
  })
}

export function followUpFrames(canvasId: string, task: AgentTask | undefined): string {
  if (!task) return ''
  const viewed = task.context?.viewingPageId
  const page = viewed ? `\nPage in view for the original request (context only): page_id="${viewed}".` : ''
  const frames = touchedFrames(canvasId, task)
  if (!frames.length) return page
  const ended = task.endedAt ? ` (ended ${new Date(task.endedAt).toISOString()})` : ''
  return `${page}\nFrames touched by the original task${ended}, as of this follow-up:\n${JSON.stringify(frames)}\nInspect the relevant ones before editing.`
}

function stageHandoff(canvasId: string, card: AgentTask) {
  const frames = touchedFrames(canvasId, card)
  return (
    '\n  Build on the existing work. Inspect relevant frames before deciding what needs changing. Preserve source material and stay within the brief and selection.' +
    (frames.length ? `\n  Frames touched so far (context only): ${JSON.stringify(frames)}` : '') +
    (card.reply
      ? `\n  Last saved response (may be from a retry, treat as context only): ${JSON.stringify(card.reply)}`
      : '')
  )
}

export function pipelinePrompt(canvasId: string, card: AgentTask, roster: Roster): string {
  const pipeline = actions.pipelineOf(card)
  if (pipeline.length < 2) return ''
  const stage = Math.min(card.stage ?? 0, pipeline.length - 1)
  const names = pipeline.map((id) => agentDisplayName(roleName(id, roster))).join(' → ')
  const route = ` [stage ${stage + 1} of ${pipeline.length}: ${names}]`
  return stage > 0 ? route + stageHandoff(canvasId, card) : route
}

export interface FeedbackItem {
  from: string
  text: string
  about: string
}

/** What came before a comment in its thread, oldest first: a reply reads against it. */
export function earlierInThread(comment: ElementComment): ElementComment[] {
  const thread = actions.commentThread(comment)
  return thread.slice(
    0,
    thread.findIndex((x) => x.id === comment.id),
  )
}

/** The system block for the skills a run's requests name with `/handle`
 *  (shared/skills.ts), from the canvas's scope. A follow-up keeps the skill
 *  its task named and a reply the one named earlier in its thread, so "make it
 *  bigger" after /brand-check still gets it. Instructions a team wrote for the
 *  running agent name skills too: a reviewer told to apply /brand-check gets it
 *  on every run; the shipped briefs are never scanned. */
export function requestedSkillsPrompt(
  canvas: { workspaceId?: string | null; ownerId?: string | null },
  work: { items: FeedbackItem[]; cards: AgentTask[]; comments: ElementComment[] },
  role?: AgentRole,
): string | undefined {
  const text = [
    role?.custom || role?.briefByTeam ? role.brief : '',
    ...work.items.flatMap((item) => [item.text, item.about]),
    ...work.cards.map((card) => card.status),
    ...work.comments.flatMap((comment) => [comment.text, ...earlierInThread(comment).map((x) => x.text)]),
  ].join('\n')
  return skillsBlock(skillsForCanvas(canvas), text)
}

export const REDESIGN_RE =
  /\b(redesign|re-?style|same style|match (?:the )?(?:style|design)|copy (?:the )?(?:style|design)|design of)\b/i

/** Where a comment is pinned, for the kickoff: the element inside its frame
 *  (with the HTML it had at comment time), or a point on the canvas with the
 *  frames under or nearest to it, so the agent knows what the human was
 *  looking at when they wrote it. */
export function describeCommentAnchor(c: ElementComment, canvas: Canvas | undefined): string {
  if (!isCanvasComment(c)) {
    const fname = (c.frameId && store.getFrame(c.frameId)?.name) || 'unknown frame'
    if (isFrameComment(c)) {
      return `on frame ${c.frameId} "${fname}" as a whole at (${Math.round(c.x)}, ${Math.round(c.y)}) in the frame, not one element`
    }
    if (c.elementId === undefined) {
      return `on frame ${c.frameId} "${fname}", an element that is no longer in the frame\n  element HTML at comment time: ${c.snippet}`
    }
    return `on frame ${c.frameId} "${fname}", the element with data-tondo-id="${c.elementId}"\n  element HTML at comment time: ${c.snippet}`
  }
  const pageName = canvas ? canvasPages(canvas).find((page) => page.id === c.pageId)?.name : undefined
  const near = canvas ? framesAround(pageFrames(canvas, c.pageId), c.x, c.y) : []
  const nearText = near.length ? `; nearest frames: ${near.map((f) => `${f.id} ("${f.name}")`).join(', ')}` : ''
  return `on the canvas at (${Math.round(c.x)}, ${Math.round(c.y)}) on page "${pageName ?? c.pageId}" — not pinned to any element${nearText}`
}

/** The frames a canvas point falls inside, or failing that the two closest
 *  to it (demo frames are product content, never the subject of a comment). */
function framesAround(frames: Frame[], x: number, y: number): Frame[] {
  const real = frames.filter((f) => !f.demo)
  const inside = real.filter((f) => x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height)
  if (inside.length) return inside
  const gap = (f: Frame) =>
    Math.hypot(Math.max(f.x - x, 0, x - (f.x + f.width)), Math.max(f.y - y, 0, y - (f.y + f.height)))
  return [...real].sort((a, b) => gap(a) - gap(b)).slice(0, 2)
}
