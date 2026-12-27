---
name: tondo-design
description: Create, inspect, and refine HTML designs on a shared Tondo canvas. Use when the user asks to work in Tondo, provides a Tondo canvas URL, or asks to implement a design from a Tondo canvas in their codebase.
---

# Tondo design

Use the connected `tondo` MCP server for Tondo work. The server provides the current tool schemas and design guidance; do not substitute local HTML files for edits the user requested on a shared canvas.

1. Call `get_guide({ topic: "tondo-instructions" })` before other Tondo tools and follow the returned workflow. Reload it if the conversation has lost that context.
2. Use the canvas ID from the user's `/c/<id>` URL or explicit canvas ID. If they have not identified a canvas, use the available discovery tools and ask them to choose when the target is ambiguous. Do not guess or create a replacement canvas for an existing design.
3. Pick one `agent_name` and keep it consistent. Read the canvas with `get_canvas`, then fetch its relevant guidelines before designing. Announce progress with `set_status` as described by the server.
4. Make the requested changes through the available Tondo tools. Inspect the rendered result with `get_frame_screenshot`, correct visual issues, and respond to feedback from people on the canvas. Clear your status when finished.
5. When the user asks to implement a Tondo design in their codebase, inspect the source frame and its screenshot first, then follow the repository's conventions. Modify the shared canvas only when the user requests design changes.
6. Finish with a link to the canvas and a brief description of the work completed.

If tools are missing, check the Tondo server URL and reconnect in the client. Never request tokens in chat.
