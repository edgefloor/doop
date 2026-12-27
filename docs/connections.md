# AI connections

Open **AI connections** in the sidebar or Settings, or visit `/connections` while signed in.
On a phone, open the sidebar from the top bar. You can skip setup and keep designing manually.

## First use

1. Choose **Connect Codex**. The course uses Codex with an OpenAI model. For a different MCP client, choose the other clients option and follow its setup steps.
2. Add the displayed MCP URL under the name `tondo`. In the CLI, use the commands in the setup dialog. In a self-hosted deployment, use the origin your client can reach and set `BETTER_AUTH_URL` to the public origin in production.
3. Sign in from the client. Verify your account. On hosted Tondo, choose the organization on the approval screen. This choice applies only to that client. Approve only the intended client.
4. Send “Use Tondo to list my canvases without changing anything.” Return to AI connections to check access. Copying configuration only puts text on your clipboard. Authorization appears after the client obtains a token. Last use records authenticated MCP requests. Token refreshes leave that timestamp unchanged.

## Manage access

- **MCP clients** act as you on the canvases your permissions allow. Disconnecting a client revokes its tokens and approval for your account. To move it, disconnect it, select the intended organization, then sign in again from the client. Changing the organization in the browser does not move an existing grant.
- **Orbit** at `/connections?section=orbit` manages your own model providers. Connecting an external MCP client does not supply a model to Orbit. Provider usage is billed separately by your provider.
- **Developer keys** at `/connections?section=keys` are for unattended tools. Save a newly issued key in a secret store when it appears. Only a prefix is listed later. Revoke a lost key and create a replacement. See [MCP configuration](mcp.md#headless-agents-agent-keys).

Self-hosted servers use the signed-in account’s permissions without a Whop organization. Existing `/settings?pane=keys` links still open developer keys, including the desktop link back to a canvas.
