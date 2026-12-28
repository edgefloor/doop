# Use the same design context in Orbit and Codex

Open a canvas and select a heading. Choose **Ask Orbit** from its context menu, then choose **Shorten this text**. Edit the draft to say how short the heading should be. You can also start on an empty canvas or select several frames or layers.

**Add context** lets you attach a frame, image, guideline, or the active brand from this canvas’s guidelines and tokens. Use the clock beside a frame to choose an earlier version. You can also open a frame’s **Version history**, select an earlier design and choose **Compare** to see it alongside the current design. **Use as reference** adds that version to the draft and targets the current frame. The earlier version stays intact. Remove a chip to exclude that item from the task. If a target is unavailable, remove it or select it again.

- **Copy for Codex** keeps the draft open. Paste the prompt into [Codex connected to Tondo](../README.md#connect-codex). The prompt contains your task and identifiers. Codex reads the referenced designs and instructions through MCP with its signed-in account. For local images, choose **Upload to canvas before copying** first. This makes them visible to canvas collaborators.
- **Ask Orbit** or Enter submits the task using the existing [Orbit connection and allowance](orbit.md). Shift+Enter adds a line. Choosing a suggestion or copying a prompt runs no model. Either handoff can add an invisible stable ID to a selected element so it remains identifiable after a reorder.

Orbit works with the brand already applied to the canvas. To compare it with another version or switch kits, use [Brand kits](../.context/reference/brands.md) or your signed-in MCP client. Review the proposed changes before applying them.

## Working across screens

You can leave everything deselected and describe the designs you see. For example, “Keep the moth on the cream homepage, take the quieter type from the second direction, and carry that feeling across the other screens on this page. Leave the second direction intact.”

On a multi-page canvas, the composer includes the open page ID when you send or copy an unselected request. The page helps locate the work. Your brief determines what changes. Orbit and connected agents can compare current previews with `list_frames` and `previews: true`. If Orbit needs to distinguish two designs, use **Reply** to answer in the same conversation.

After a manual change, **Continue** or **Reply** keeps the original conversation. Orbit can see the latest editor and save time for frames the original task touched. A new task starts a separate conversation.

## Shared instructions

Use **Add context → Instructions for this task** for a note in the editable draft. A submitted note stays in that task’s history. To reuse guidance, choose **Edit** beside project or organization instructions, then **Save for everyone**. To delete it, choose **Clear text** and **Remove for everyone**. Check the guidance you want to include in a task.

Project instructions belong to this canvas. Saving requires durable edit access. Organization instructions require an owner or admin to change them and appear only on canvases in that workspace. A shared link alone grants no access to these instructions.

## Self-hosting

Start the updated server normally to apply migration `0093_orbit.sql`. Reconnect an existing MCP client if it caches its tool list. The new reads are `get_frame_version` and `get_orbit_instructions`. No additional subscription or provider configuration is required for copying.
