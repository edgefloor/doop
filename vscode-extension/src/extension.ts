import * as vscode from 'vscode'
import { agentPrompt, connectAgents, TondoMcpProvider } from './agents.ts'
import { Auth } from './auth.ts'
import { CanvasPanels, VIEW_TYPE, type CanvasRef } from './canvasPanel.ts'
import { CanvasTree, type CanvasInfo } from './canvases.ts'
import { callTool, canvasIdFrom, canvasUrl, serverUrl } from './server.ts'

/* Tondo in the editor, modelled on how pen.dev sits in VS Code, but online:
   the activity bar lists the account's canvases, a canvas opens as a tab
   showing the live Tondo app, and the coding agents in and around the editor
   get Tondo's MCP server signed in as the same person, so what they design
   streams into that tab as they work. */

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Tondo', { log: true })
  const auth = new Auth(context, log)
  const tree = new CanvasTree(auth)
  const panels = new CanvasPanels(context, auth)
  const mcp = new TondoMcpProvider(auth)

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90)
  status.name = 'Tondo'

  const sync = async () => {
    const signedIn = await auth.signedIn()
    await vscode.commands.executeCommand('setContext', 'tondo.signedIn', signedIn)
    const user = auth.user()
    status.text = signedIn ? '$(layout) Tondo' : '$(layout) Tondo: sign in'
    status.tooltip = signedIn
      ? `Signed in to ${new URL(serverUrl()).host}${user ? ` as ${user.email}` : ''}`
      : `Sign in to ${new URL(serverUrl()).host}`
    status.command = signedIn ? 'tondo.openCanvas' : 'tondo.signIn'
    status.show()
    tree.refresh()
  }

  /* An item from the tree, a CanvasRef from a command, or the focused Tondo tab. */
  const canvasOf = (arg: unknown): CanvasRef | undefined => {
    if (arg && typeof arg === 'object') {
      const value = arg as { id?: unknown; name?: unknown; canvas?: CanvasInfo }
      if (value.canvas) return { id: value.canvas.id, name: value.canvas.name }
      if (typeof value.id === 'string')
        return { id: value.id, name: typeof value.name === 'string' ? value.name : value.id }
    }
    return panels.activeCanvas()
  }

  const pickCanvas = async (): Promise<CanvasRef | undefined> => {
    const loading = tree.list().length ? Promise.resolve(tree.list()) : tree.load()
    type Item = vscode.QuickPickItem & { canvas?: CanvasInfo }
    const pick = await vscode.window.showQuickPick<Item>(
      loading.then((canvases): Item[] => [
        { label: '$(add) New canvas…' },
        ...canvases.map((canvas) => ({
          label: canvas.name,
          description: canvas.workspace_name ?? (canvas.shared ? 'shared with you' : ''),
          canvas,
        })),
      ]),
      { title: 'Open a Tondo canvas', placeHolder: 'Search your canvases', matchOnDescription: true },
    )
    if (!pick) return undefined
    if (!pick.canvas) return newCanvas()
    return { id: pick.canvas.id, name: pick.canvas.name }
  }

  const newCanvas = async (): Promise<CanvasRef | undefined> => {
    const key = await auth.key()
    if (!key) return void vscode.window.showWarningMessage('Tondo: sign in first.')
    const name = await vscode.window.showInputBox({
      title: 'New Tondo canvas',
      prompt: 'Name the canvas',
      value: vscode.workspace.name ?? '',
      validateInput: (value) => (value.trim() ? null : 'Give it a name'),
    })
    if (!name) return undefined
    try {
      const canvas = await callTool<{ id: string; name: string }>(key, 'create_canvas', { name: name.trim() })
      tree.refresh()
      return { id: canvas.id, name: canvas.name }
    } catch (err) {
      void vscode.window.showErrorMessage(`Tondo: could not create the canvas. ${(err as Error).message}`)
      return undefined
    }
  }

  const command = (id: string, run: (...args: unknown[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, run))

  command('tondo.signIn', () => auth.signIn())
  command('tondo.useAgentKey', () => auth.useAgentKey())
  command('tondo.signOut', async () => {
    await auth.signOut()
    void vscode.window.showInformationMessage(
      "Tondo: signed out. The editor's agent key was removed, so agents you connected with it are signed out too.",
    )
  })
  command('tondo.refresh', () => tree.refresh())
  command('tondo.newCanvas', async () => {
    const canvas = await newCanvas()
    if (canvas) await panels.show(canvas)
  })
  command('tondo.openCanvas', async (arg) => {
    const canvas = arg ? canvasOf(arg) : await pickCanvas()
    if (canvas) await panels.show(canvas)
  })
  command('tondo.openCanvasUrl', async () => {
    const input = await vscode.window.showInputBox({
      title: 'Open a Tondo canvas',
      prompt: 'Paste a canvas link',
      placeHolder: `${serverUrl()}/c/…`,
      validateInput: (value) => (canvasIdFrom(value) ? null : 'Not a Tondo canvas link'),
    })
    const id = input ? canvasIdFrom(input) : null
    if (!id) return
    const known = tree.list().find((canvas) => canvas.id === id)
    await panels.show({ id, name: known?.name ?? 'Tondo canvas' })
  })
  command('tondo.openInBrowser', (arg) => {
    const canvas = canvasOf(arg)
    if (canvas) void vscode.env.openExternal(vscode.Uri.parse(canvasUrl(canvas.id)))
  })
  command('tondo.openTondo', () => vscode.env.openExternal(vscode.Uri.parse(serverUrl())))
  command('tondo.copyLink', async (arg) => {
    const canvas = canvasOf(arg)
    if (!canvas) return
    await vscode.env.clipboard.writeText(canvasUrl(canvas.id))
    void vscode.window.setStatusBarMessage('Tondo: link copied', 2500)
  })
  command('tondo.copyAgentPrompt', async (arg) => {
    const canvas = canvasOf(arg)
    if (!canvas) return
    await vscode.env.clipboard.writeText(agentPrompt(canvas))
    void vscode.window.showInformationMessage(
      'Tondo: a prompt naming this canvas is on your clipboard. Paste it into your agent and finish the sentence.',
    )
  })
  command('tondo.reloadCanvas', () => panels.reload())
  command('tondo.connectAgents', () => connectAgents(auth))

  context.subscriptions.push(
    log,
    status,
    vscode.window.registerUriHandler(auth),
    vscode.window.registerTreeDataProvider('tondo.canvases', tree),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, panels),
    vscode.lm.registerMcpServerDefinitionProvider('tondo.mcp', mcp),
    auth.onDidChange(() => {
      void sync()
      void panels.reloadAll()
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('tondo.serverUrl')) {
        panels.closeAll()
        auth.serverChanged()
      }
      if (event.affectsConfiguration('tondo.registerMcpServer')) mcp.refresh()
    }),
  )
  void sync()
}

export function deactivate(): void {}
