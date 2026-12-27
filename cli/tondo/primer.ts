/**
 * What an agent needs to know to use the CLI. MCP clients are handed Tondo's server instructions
 * when they connect; a shell hands an agent nothing, so `tondo guide` prints this ahead of the
 * guide and `tondo init` leaves a pointer to it where the agent's harness looks.
 */

export const PRIMER = `# Tondo from the command line

Tondo is a shared design canvas: frames are HTML documents that render live for everyone on the
canvas. This CLI is Tondo's MCP tool set shaped for a shell. Frames are local files you edit with
your own tools, and images land on disk instead of in your context.

## The loop

  tondo link <canvas>          once per directory; \`tondo canvases\` lists them, --create "Name" makes one
  tondo pull                   the canvas's frames -> designs/*.html, its components -> designs/components/
  (edit the files)
  tondo push                   changed files -> the canvas, live for everyone watching
  tondo screenshot <file>      prints the path of an image: open it and look. Do this after every push.
  tondo inspect <file>         overflow, clipped text and overlaps, as data
  tondo wait                   blocks until a person leaves feedback or a comment (run it in the background)

## Rules

- A new design is a new file: write designs/pricing.html, then
  \`tondo push designs/pricing.html --width 1440 --height 900\`.
- Keep every data-tondo-* attribute you find in a file: comments, links and prototype wiring hang
  on them. When push says it rewrote a file (the canvas stores some markup differently, such as
  a component instance), read the file again before the next edit.
- Exit code 4 is not signed in: a person runs \`tondo login\` (\`tondo login --device\` on a machine
  they are not sitting at, over SSH or in a container); CI sets TONDO_API_KEY instead.
- Exit code 3 is a conflict: someone changed the frame on the canvas since your pull.
  \`tondo diff <file>\` shows it; \`tondo pull <file> --force\` takes theirs, \`tondo push <file> --force\` yours.
- Components: each is three files in designs/components/ (button.html is the template with one
  root element, button.css its rules, button.json its name, description and props). Edit them and
  push, and every instance on the canvas follows. A new one is a new .html there (with .css and
  .json if it needs them). In a frame, an instance is \`<tondo-use component="Button" label="Save">\`:
  never redraw a component's markup by hand. Before the first screen of a new product, write its
  component system (Button, Input, the nav, a card), then compose screens from it.
- A frame file with <tondo-use> shows no component in a browser. \`tondo screenshot\` shows the real
  page; \`tondo expand <file>\` writes it with every component and token written out, to read or
  open (never edit or push that file). To implement approved designs as code:
  \`tondo pull --ready --expand\`.
- Colors, fonts and sizes are design tokens, written var(--name). \`tondo tokens pull\` lists them;
  \`tondo tokens push tokens.json\` adds or changes them. Never a palette on a frame's :root.
- Images: \`tondo asset upload ./logo.svg\` prints a URL to reference. Never a base64 data: URI.
- A line starting HUMAN FEEDBACK is a request from a person on the canvas: handle it before your plan.
- \`tondo status "Designing the pricing page"\` shows people what you are working on; "" clears it.
- Only a person marks a frame ready for dev.

## Everything else

The guide names MCP tools. Each one is \`tondo call <tool> key=text ...\` (key:=json for a
number, boolean or list, key@=file for a file's contents; canvas_id and agent_name are filled in for you); \`tondo tools\` lists them and \`tondo tools <name>\` shows one's arguments.
Where the guide says get_canvas use \`tondo frames\`; get_frame / set_frame_html / append_frame_html /
edit_frame_html are pull, edit the file, push; get_frame_screenshot is \`tondo screenshot\`;
inspect_frame is \`tondo inspect\`; export_frame is \`tondo export\`; get_feedback is \`tondo wait\`;
upload_asset is \`tondo asset upload\`; get_component / create_component / update_component are the
files in designs/components/ and get_component_preview is \`tondo screenshot\` on one of them.
Designs made in Paper, or static JSX files, become frames by rule with \`tondo import\` (\`tondo import --help\`; \`tondo import paper list --file <file>\` shows a file's artboards, and each one imported is one of the few calls Paper allows a week, so import with --id, not --all).
Instance overrides, libraries, comments, prototypes, other imports and searches go through \`tondo call\`. Add --json to any command for one JSON document on stdout.
`

export const SKILL = `---
name: tondo
description: Design on a Tondo canvas from the shell with the Tondo CLI. Use when asked to design, mock up or redesign a screen, page or component in Tondo, to implement a Tondo frame as code, or to sync design tokens or assets with a Tondo canvas.
---

# Tondo

This project is linked to a Tondo canvas (\`.tondo/config.json\`). Use the \`tondo\` CLI.

1. Run \`tondo guide\` once and follow it: it explains the loop and Tondo's design conventions.
2. \`tondo pull\`, edit the HTML files, \`tondo push\`, then \`tondo screenshot <file>\` and look at the image.
3. When the work is with a person for review, run \`tondo wait\` in the background; it exits when they answer.

\`tondo help\` lists every command.
`

export const AGENTS_BLOCK_START = '<!-- tondo:start -->'
export const AGENTS_BLOCK_END = '<!-- tondo:end -->'

export const AGENTS_BLOCK = `${AGENTS_BLOCK_START}
## Tondo

Designs for this project live on a Tondo canvas (\`.tondo/config.json\`). Work on them with the
\`tondo\` CLI: run \`tondo guide\` once and follow it, then \`tondo pull\`, edit the HTML files,
\`tondo push\`, and check with \`tondo screenshot <file>\`. \`tondo wait\` blocks until a person leaves
feedback. \`tondo help\` lists every command.
${AGENTS_BLOCK_END}`
