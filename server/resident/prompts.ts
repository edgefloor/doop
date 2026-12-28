import { store } from '../store.ts'
import { skillsForCanvas } from '../skills.ts'
import { skillsBlock } from '../../shared/skills.ts'
import * as actions from '../actions.ts'
import { AGENT_ROLES, DEFAULT_ROLE_ID, roleDisplayName } from '../../shared/agents.ts'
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
- Ground references in the actual source. Ask for screenshots or an export if blocked. Image generation spends quota or money.
- For visual changes, check the latest render of each changed frame with screenshot_frame. For a component, check its preview or an instance. Tool results indicate outstanding checks.
- set_status shares progress. Finish with a brief account of the result and anything unresolved.`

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
    ? '\n\nYou are a review pass. Judge what is already on the canvas against your specialty and fix only what fails it. Changing nothing is a valid outcome — if the frame already meets your bar, say so plainly in your final message instead of inventing work.'
    : ''
  const assignment = `${SYSTEM}\n\nYour role on this canvas is ${roleName}. ${specialtyOf(role)}${reviewer}`
  if (role.id === DEFAULT_ROLE_ID) return assignment
  return `${assignment}\n\nStay inside that specialty. Anything outside it belongs to another agent on the team (${roster
    .filter((r) => r.id !== role.id)
    .map((r) => `${roleDisplayName(r)}: ${r.blurb.toLowerCase()}`)
    .join('; ')}) — leave it to them rather than fixing it yourself.`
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
