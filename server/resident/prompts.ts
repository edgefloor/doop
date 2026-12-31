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
- Ground references in the actual source. Ask for screenshots or an export if blocked. Image generation spends quota or money.
- Consider the whole brief before building. For related screens, settle the shared design, state and navigation first. Reserve empty frames when you need their IDs or positions in advance.
- Choose how much to write at once based on the number of screens, their dependencies and how long each will take to generate. Make small edits directly and batch quick variations. Write each finished screen to the canvas before starting another substantial screen.
- For a complex new screen, stream independently renderable sections with append_frame_html. For an existing screen, make targeted edits or keep the current design visible until its replacement is complete.
- Multi-screen designs can share CSS and JavaScript with create_component(shared_code) and a single <tondo-use> per screen. For state across prototype screens, use the player's temporary sessionStorage methods. Check changed flows with test_prototype and report any untested behavior separately from visual checks.
- For visual changes, check the latest render of each changed frame with screenshot_frame and review related screens together for consistency. For a component, check its preview or an instance. Tool results indicate outstanding checks.
- Group independent reads or screenshots in one turn. Call import_webpage separately. Use set_status when focus shifts and before slow work such as image generation. Finish with a brief account of the result and anything unresolved.`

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
  if (role.id === DEFAULT_ROLE_ID) return assignment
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
