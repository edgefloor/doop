import { DESIGN_BRIEF, RENDER_REVIEW } from '../designReview.ts'
import { CANVAS_CONTEXT } from '../guide.ts'

export const INSTRUCTIONS = `Tondo is a shared live design canvas. get_canvas lists the current frames, pages and guidelines. get_guide({ topic: "tondo-instructions" }) has optional reference material.
${DESIGN_BRIEF}
${CANVAS_CONTEXT}
${RENDER_REVIEW}
view_website is for read-only inspection. import_webpage adds an editable snapshot. Preserve the source and use its actual content. generate_image spends quota or money.
Use a consistent agent_name. set_status shares progress. HUMAN FEEDBACK blocks carry requests from collaborators. get_frame_screenshot and inspect_frame can verify changes. report_issue records Tondo problems.`
