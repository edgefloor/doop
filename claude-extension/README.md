# Tondo for Claude Desktop

Open **Connect AI** on your canvas and copy the MCP URL. Use that URL in Claude's connector settings and approve the connection in your browser.

For the desktop extension, run `bun run build:claude-extension` from the repository root. With the self-hosted server running, download `/claude-extension/tondo.mcpb` from your own origin. Open the file in Claude Desktop, enter the full server URL including `/mcp`, then sign in. Remote hosts require HTTPS. Local development uses `http://localhost:4300/mcp`.

The hosted web build omits desktop downloads. Use the [MCP endpoint](../docs/mcp.md) directly on that installation.
