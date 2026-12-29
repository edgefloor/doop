import { writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { reviewSignals } from '../../server/designReview.ts'
import type { FrameInspection } from '../../server/screenshot.ts'
import { mcp, mcpBlocks, type CanvasState } from './canvas.ts'
import type { Call } from './proxy.ts'
import type { Task } from './tasks.ts'

// Public briefs and synthetic product states only. Each run starts empty.
// Keep the original customer canvases and their assets out of the fixtures.
function brief(id: string, count: number, width: number, height: number, request: string): Task {
  return {
    id,
    prompt: `${request} Deliver exactly ${count} visible frames at ${width}×${height} px each. Keep type editable. No paid image generation or extra reference frames.`,
    check(_before, after) {
      if (after.frames.length !== count) return `Expected ${count} frames, found ${after.frames.length}`
      for (const frame of after.frames) {
        const box = JSON.parse(frame.box) as { width: number; height: number; hidden?: boolean }
        if (box.hidden || !frame.html.trim()) return `${frame.name} is hidden or empty`
        if (box.width !== width || box.height !== height) return `${frame.name} has the wrong dimensions`
      }
    },
  }
}

export const DESIGN_TASKS = [
  brief(
    'garden',
    4,
    1080,
    1350,
    'Create four distinct Hungarian social ads for gabikertjebol.hu. Use real products, imagery and supported claims. Give each concept its own reason to stop scrolling.',
  ),
  brief(
    'phone',
    2,
    1080,
    1350,
    'Create two Apple ads for one current iPhone on apple.com. Show a physical detail up close in one and a real purchase choice in the other.',
  ),
  brief(
    'publishing',
    4,
    432,
    802,
    'Design the mobile publishing flow for a website editor. Show review of pending changes, deployment in progress, success with a shareable URL and a rollback confirmation. Carry site studio.example and versions 18 and 19 through the flow.',
  ),
  brief(
    'landing',
    1,
    1440,
    2400,
    'Design a landing page for a neighbourhood tool library. Lead with borrowing a drill, show how pickup and return work and let the reader reserve it. Membership is £15 a year.',
  ),
  brief(
    'deck',
    3,
    1600,
    900,
    'Design three board slides for a library. Borrowing grew from 220 to 350 loans per month. Saturday wait time rose from 4 to 13 minutes. Make the case for testing a second collection desk without inventing evidence.',
  ),
]

/** Capture evidence after the agent clock stops, outside its recording proxy.
 * Keep visual judgements separate from objective delivery failures. */
export async function designEvidence(
  base: string,
  key: string,
  canvas: CanvasState,
  calls: Call[],
  dir: string,
  signal: AbortSignal,
) {
  // The proxy records completed calls. Only count successful screenshot
  // responses for delivered frames, excluding references and failed calls.
  const checks = new Map<string, number>()
  let creates = 0
  for (const call of calls) {
    if (call.error) continue
    if (call.tool === 'create_frame') creates++
    const id = call.args.frame_id
    if (typeof id === 'string' && ['screenshot_frame', 'get_frame_screenshot'].includes(call.tool) && !checks.has(id))
      checks.set(id, creates)
  }
  const tiles = []
  const frames = []
  let problemCount = 0
  let broken = false
  // Bound the cost even when a model ignored the requested count.
  for (const [index, frame] of canvas.frames.slice(0, 6).entries()) {
    const number = index + 1
    const args = { frame_id: frame.id }
    const blocks = await mcpBlocks(base, key, 'get_frame_screenshot', args, signal)
    const data = blocks.find((block) => block.type === 'image')?.data
    if (!data) throw new Error(`Missing render for frame ${number}`)
    const image = Buffer.from(data, 'base64')
    writeFileSync(path.join(dir, `frame-${number}.jpg`), image)
    const { data: input, info } = await sharp(image)
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
      .jpeg()
      .toBuffer({ resolveWithObject: true })
    tiles.push({ number, input, width: info.width, height: info.height })
    const report = await mcp<FrameInspection>(base, key, 'inspect_frame', args, signal)
    problemCount += report.problemCount
    broken ||= report.problems.some((problem) => problem.type === 'broken-image')
    const checked = checks.has(frame.id)
    frames.push({ number, id: frame.id, name: frame.name, checked, problems: report.problems })
  }
  const hints = await reviewSignals(tiles)
  const firstChecks = canvas.frames.flatMap(({ id }) => checks.get(id) ?? [])
  const metrics = {
    createsBeforeFirstScreenshot: firstChecks.length ? Math.min(...firstChecks) : null,
    captured: frames.length,
    checked: frames.filter((frame) => frame.checked).length,
    problemCount,
    hints: hints.length,
  }
  writeFileSync(path.join(dir, 'review.json'), JSON.stringify({ metrics, frames, hints }, null, 2))
  return { metrics, broken }
}
