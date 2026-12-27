/** Connect AI: the agent picker, each agent's setup steps, and the desktop Codex hand-off. */
export const connect = {
  copyPrompt: 'Copy Codex prompt',
  promptCopied: 'Prompt copied. Paste it into Codex.',
  contextUnavailable: 'A target or reference is unavailable. Check your selection and try again.',
  privateTask: 'Remove markup, credentials and signed links from the task before copying.',
  copyPromptManually: 'Select and copy this prompt for Codex',
  canvasScope: 'Use this canvas',
  includesDraft: 'Includes Orbit draft',
  referenceCount: 'References · {count}',
  frameScope: 'Selected frames · {count}',
  workflow: 'How do you want to work?',
  manual: 'Explore first',
  manualHint: 'Start with a blank canvas. You can connect an agent anytime from the sidebar.',
  codexRemote:
    'Sign in with your own Codex account. Add a remote MCP server named “tondo” using this URL, then approve access to this organization.',
  codexTerminal: 'Set up with the Codex CLI',
  firstPrompt: 'First message',
  listCanvases: 'Use Tondo to list my canvases without changing anything.',
  usage:
    'Your Whop membership covers Tondo. You pay your AI provider for model usage. Configure Orbit separately in Settings.',
  invitation: 'You’re invited to {name}',
  viewInvites: 'View invitations',
  retryAccess: 'Couldn’t refresh access. Retrying shortly.',
  privateWork: 'Members own their private canvases. Arrange a handoff before removing anyone.',
  removeMember:
    'Remove {name}? They will lose access to this organization. Their private canvases will not transfer to you.',
  openTondo: 'Open Tondo',

  blurbClaudeCode: 'Connect from your terminal',
  blurbClaude: 'Add Tondo to Claude',
  blurbChatgpt: 'Connect in your browser',
  blurbCodex: 'Course setup · Codex CLI and desktop',
  blurbVibe: 'Vibe CLI and Vibe Desktop',
  blurbCursor: 'Add Tondo to Cursor',
  otherClientName: 'Other MCP client',
  headlessName: 'Headless agent or server',
  blurbHeadless: 'n8n, Mastra, CI and scripts, with an agent key',
  blurbOtherClient: 'Use a manual connection',

  chooseTitle: 'Choose your agent',
  chooseLede:
    'Every lesson uses Codex with an OpenAI model. Match the lesson’s model and settings for similar results, or choose another compatible MCP client.',

  pointAtTitle: 'Point it at this canvas',
  pointAtWithPrompt: 'Paste this as your first message. Everything else the agent needs comes from the server.',
  pointAtNoPrompt: 'Open a canvas and tell the agent to work on it. Everything else it needs comes from the server.',
  approveSignInTitle: 'Approve the sign-in',

  claudeCodeLede: 'Three steps, about a minute. Claude Code then designs on this canvas as you.',
  claudeCodeAddTitle: 'Add Tondo as an MCP server',
  claudeCodeAddBefore: 'Run this once in any terminal. It registers the ',
  claudeCodeAddAfter: ' server for every project.',
  claudeCodeSignInTitle: 'Sign in from Claude Code',
  claudeCodeSignInBefore: 'Inside Claude Code type ',
  claudeCodeSignInPick: ', pick ',
  claudeCodeSignInThen: ', then ',
  claudeCodeSignInAfter: '. A browser tab opens so you can approve the connection.',

  claudeDesktopLede: 'Add Tondo from the desktop app, confirm in Claude, and start designing together.',
  claudeDesktopAddTitle: 'Add Tondo to Claude Desktop',
  claudeDesktopAddBody:
    'Click Add to Claude in the Tondo desktop app, then confirm the installation in Claude. Your Tondo server address is filled in for you.',
  claudeDesktopConnectTitle: 'Connect your Tondo account',
  claudeDesktopConnectBody:
    'Enable the extension in Claude. Sign in to Tondo in the browser that opens and approve the connection.',
  claudeDesktopPointWithPrompt:
    'Start a new Claude chat, enable Tondo in the tools menu, and send this as your first message.',
  claudeDesktopPointNoPrompt:
    'Start a new Claude chat, enable Tondo in the tools menu, and tell it which canvas to work on.',

  claudePublicLede: 'Claude’s online connector needs a publicly reachable HTTPS server.',
  claudeLocalTitle: 'Use the desktop connection for this server',
  claudeLocalBody:
    'This Tondo address is local or uses HTTP. Choose Desktop app above to connect from your computer, or open Tondo at its public HTTPS address.',

  claudeWebLede: 'Add Tondo to your Claude account, approve the connection, and start designing. No download needed.',
  claudeWebAddTitle: 'Add Tondo to Claude',
  claudeWebAddBody:
    'Open Claude with Tondo’s name and server address already filled in. Review the details and add the connector.',
  addToClaude: 'Add to Claude',
  claudeWebApproveBody: 'Click Connect on the new connector. A browser tab opens so you can approve the connection.',
  claudeWebPointWithPrompt: 'In a new chat enable Tondo under the tools menu and send this as your first message.',
  claudeWebPointNoPrompt: 'In a new chat enable Tondo under the tools menu and tell it which canvas to work on.',

  chatgptPublicLede: 'ChatGPT needs a public HTTPS address or a secure tunnel to reach this Tondo server.',
  chatgptReachTitle: 'Make your Tondo server reachable',
  chatgptReachBody:
    'ChatGPT cannot reach this address directly. Open your public HTTPS Tondo address and start this connection there, or configure an OpenAI Secure MCP Tunnel for this server.',
  chatgptGuide: 'View ChatGPT setup guide',

  chatgptLede: 'No download. Open ChatGPT, paste the server address below, and approve the Tondo connection.',
  chatgptOpenTitle: 'Open ChatGPT plugins',
  chatgptOpenBefore: 'Click the ',
  chatgptOpenMiddle: ' button on the Plugins page, then ',
  chatgptOpenAfter: '. Your account or workspace must allow custom servers.',
  chatgptOpenButton: 'Open ChatGPT setup',
  chatgptAddTitle: 'Add Tondo and sign in',
  chatgptAddBefore: 'Name it ',
  chatgptAddDescribe: ', describe it as a design canvas, and paste this as the MCP server URL. Choose ',
  chatgptAddReview: ', review the permissions, then select ',
  chatgptAddAfter: '. Sign in to Tondo when prompted and install the resulting plugin.',
  chatgptPointWithPrompt: 'Start a new chat, type @ and select Tondo, then send this as your first message.',
  chatgptPointNoPrompt: 'Start a new chat, type @ and select Tondo, then tell it which canvas to work on.',

  codexLede: 'Connect Tondo to Codex, sign in, and start designing.',
  codexAddTitle: 'Add Tondo to Codex',
  codexAddBody: 'This works with Codex CLI and the Codex tab in the ChatGPT desktop app.',
  codexSignInTitle: 'Sign in from Codex',
  codexSignInBody:
    'Open a new Codex chat. If Tondo needs authentication, sign in from its MCP settings. For Codex CLI, run the command below and approve the connection in your browser.',

  vibeLede: 'Connect Tondo to Vibe, sign in, and start designing.',
  vibeAddTitle: 'Add Tondo to Vibe',
  vibeAddBody: 'Vibe CLI and Vibe Desktop share the same MCP configuration.',
  vibeSignInTitle: 'Sign in from Vibe',
  vibeSignInBody:
    'Adding the server opens your browser to approve the connection. In a Vibe session, run the command below if Tondo asks you to sign in again.',

  cursorLede: 'Add Tondo to Cursor, sign in, and start designing together.',
  cursorAddTitle: 'Add Tondo to Cursor',
  cursorAddBody: 'Open Cursor and review the server connection. No file download needed.',
  cursorApproveBody:
    'Enable the tondo server in Cursor and complete its browser sign-in. Your agent can then work on the canvases you can access.',
  cursorPointWithPrompt: 'Open the Agent chat and send this as your first message.',
  cursorPointNoPrompt: 'Open the Agent chat and tell it which canvas to work on.',

  mcpLede: 'Tondo is a streamable-HTTP MCP server with OAuth. Any client that supports that can design here.',
  mcpConfigTitle: "Add this server to your client's MCP config",
  mcpConfigBefore: 'Windsurf, Zed, Cline and VS Code all read a JSON file like this. Paste the ',
  mcpConfigAfter: ' entry into it.',
  mcpApproveBody:
    'The first time your client connects, a browser tab opens to authorize it. The agent then works as you, and its edits are attributed to you.',

  connectAgentTitle: 'Connect {name}',
  claudeMethodAria: 'Claude connection method',
  desktopApp: 'Desktop app',
  connectOnline: 'Connect online',
  connectionHelp: 'Connection help',
  helpBefore: 'If Claude asks you to sign in first, return here and click Add to Claude again. You can also use ',
  helpAfter: ' in Claude with this address:',
  mcpMethodAria: 'How the client signs in',
  mcpBrowser: 'Sign in with a browser',
  mcpAgentKey: 'Agent key (headless)',
  agentKeyLede:
    'For agents that run without a person at a browser. The key acts as you, on the canvases you can reach.',
  agentKeyCreateTitle: 'Create an agent key',
  agentKeyCreateBody:
    'Name it after the agent that will use it. Copy the key when it appears: it is shown only once, and you can revoke it there at any time.',
  agentKeyOpen: 'Open developer keys',
  agentKeySendTitle: 'Send it with every request',
  agentKeySendBody:
    'Add the server with your key as a bearer header, replacing dpk_… with it. n8n’s MCP Client node, Mastra’s MCPClient and most MCP SDKs take headers like this.',
  done: 'Done',

  arrived: '{name} is here — it worked',
  listening: 'listening for {name}…',
  yourAgent: 'your agent',

  codexSetupTitle: 'Open the matching Tondo server',
  codexSetupBody:
    'This setup link is for a different Tondo server or is incomplete. Open Connect AI in the desktop app for that server, or use the manual Codex setup in your browser.',
  vibeSetupTitle: 'Open the matching Tondo server',
  vibeSetupBody:
    'This setup link is for a different Tondo server or is incomplete. Open Connect AI in the desktop app for that server, or use the manual Vibe setup in your browser.',
  backToTondo: 'Back to Tondo',
} as const
