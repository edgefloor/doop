import { validationFailure } from '../orbit/toolDiagnostics.ts'
import { instructionAccess } from '../access.ts'
import { basename } from 'node:path'
import { workerFor, executionTarget } from '../orbit/hostAccess.ts'
import { RemoteWorkspace, type WorkspaceBackend } from '../orbit/remoteWorkspace.ts'
import { RecoveryError } from '../orbit/recovery.ts'
import sharp from 'sharp'
import { z } from 'zod'
import type Anthropic from '@anthropic-ai/sdk'
import { HostWorkspace } from '../orbit/hostWorkspace.ts'
import { env } from '../env.ts'
import { store } from '../store.ts'
import { narrateAgent } from '../actions.ts'
import { TOOL_SHAPES } from '../agentToolShapes.ts'
import { readFileBytes } from '../canvasFiles.ts'
import { uploadImage } from '../agentAssets.ts'
import { addCanvasFont, uploadedFontResult } from '../canvasFontUpload.ts'
import { MAX_FONT_BYTES } from '../../shared/fonts.ts'
import { takeUploadSlot } from '../mcp/rateLimits.ts'
import { uploadCap } from '../entitlements.ts'
import { findBrowserPath } from '../screenshot.ts'
import type { OrbitTask } from './session.ts'
import { showOperation } from './progress.ts'
import { recordFrameWrite } from './execTool.ts'
import { fileScopeParameter, jsonSchemaOf } from './toolSchemas.ts'
import { MAX_REWRITE_CHARS } from './frameHtml.ts'
import { imageBlocks } from './images.ts'

const path = z.string().min(1).max(1024).describe('Relative to this conversation’s persistent working directory.')
const wait_ms = z
  .number()
  .int()
  .min(0)
  .max(30000)
  .optional()
  .describe('Wait up to this many milliseconds, then return a running process ID. Default 10000.')
const file = z.object({ path })
const size = z.number().int().min(100).max(2560).optional()
export const browserOptions = z.object({
  url: z.url({ protocol: /^https?$/ }).optional(),
  path: path.optional(),
  width: size,
  height: size,
  script: z.string().max(24000).optional(),
})

type Reply = Anthropic.ToolResultBlockParam
type WorkspaceCall = (
  call: Anthropic.ToolUseBlockParam,
  signal: AbortSignal,
  notify?: (note: string) => void,
) => Promise<Reply['content']>
export type WorkspaceTools = ReturnType<typeof workspaceTools>

type WorkspaceTask = Pick<
  OrbitTask,
  'canvasId' | 'actor' | 'runState' | 'abort' | 'runTools' | 'allowed' | 'canceled' | 'execute'
>

export function workspaceTools(task: WorkspaceTask, user: string, root: string) {
  const { canvasId, actor, runState } = task
  const getCanvas = () => store.getCanvas(canvasId)
  const workspaceId = getCanvas()?.workspaceId
  const target = executionTarget(user)
  const worker = workerFor(user)
  if (!target) throw new RecoveryError()
  const tools: Anthropic.Tool[] = []
  const calls = new Map<string, WorkspaceCall>()
  const access = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (
      executionTarget(user) !== target ||
      !(await task.allowed()) ||
      task.canceled() ||
      getCanvas()?.workspaceId !== workspaceId
    )
      throw new Error('Workspace access ended')
    if (worker) {
      const current = await instructionAccess(user, canvasId)
      if (!current?.editProject || (current.workspaceId ?? '') !== (workspaceId ?? ''))
        throw new Error('Workspace access ended')
    }
    signal.throwIfAborted()
  }
  const workspace: WorkspaceBackend = worker
    ? new RemoteWorkspace(
        worker,
        { attempt: runState.trace?.id, user, team: workspaceId ?? '', canvas: canvasId, thread: root },
        task.abort,
        () => access(task.abort.signal),
        () => {
          runState.trace?.record('workspace-queued')
          narrateAgent(canvasId, actor, 'Waiting for a free workspace…')
        },
      )
    : HostWorkspace.forThread(env.TONDO_ORBIT_HOST_DIR, [user, workspaceId ?? '', canvasId, root], findBrowserPath())
  function tool<S extends z.ZodObject>(
    name: string,
    description: string,
    schema: S,
    run: (input: z.output<S>, signal: AbortSignal) => Promise<Reply['content']>,
  ) {
    tools.push({ name, description, input_schema: jsonSchemaOf(schema) })
    calls.set(name, (block, signal) => run(schema.parse(block.input), signal))
  }
  tool(
    'workspace_exec',
    (workspace.isolated
      ? 'Run a shell command in a private Linux container with only loopback networking. Persist files under /work.'
      : 'Run a shell command directly on the operator’s server with its filesystem and network access.') +
      ' The working directory persists across replies. Processes end with the run. Node require can load puppeteer-core and sharp. Use workspace_process for long commands. Returns combined output, exitCode, signal and a log path. Only poll an ID while running is true.',
    z.object({
      command: z.string().min(1).max(64000),
      wait_ms,
      stdin_open: z.boolean().optional(),
    }),
    async ({ command, wait_ms, stdin_open }, signal) =>
      JSON.stringify(await workspace.exec(command, wait_ms ?? 10000, !!stdin_open, signal)),
  )
  tool(
    'workspace_process',
    'Collect only new output since the previous poll of a running command, write stdin, send EOF or terminate its process group.',
    z.object({
      id: z.string(),
      wait_ms,
      stdin: z.string().max(64000).optional(),
      eof: z.boolean().optional(),
      stop: z.boolean().optional(),
    }),
    async ({ id, wait_ms, stdin, eof, stop }) =>
      JSON.stringify(await workspace.poll(id, wait_ms ?? 10000, stdin, eof, stop)),
  )
  tool(
    'workspace_write',
    'Write or replace a UTF-8 file. Use workspace_exec to create directories.',
    file.extend({ text: z.string().max(100000) }),
    async ({ path, text }) => JSON.stringify(await workspace.write(path, text)),
  )
  tool(
    'workspace_read',
    'Read a UTF-8 file in chunks of 16000 characters. For large files use shell commands.',
    file.extend({ offset: z.number().int().min(0).optional() }),
    async ({ path, offset = 0 }) => {
      const text = (await workspace.read(path, 5 * 1024 * 1024)).toString()
      return JSON.stringify({
        text: text.slice(offset, offset + 16000),
        next_offset: offset + 16000 < text.length ? offset + 16000 : null,
      })
    },
  )
  if (runState.vision) {
    tool('workspace_image', 'View an image from the working directory.', file, async ({ path }) => {
      const data = await workspace.read(path, 32 * 1024 * 1024)
      const image = await sharp(data, { limitInputPixels: 64_000_000 })
        .autoOrient()
        .resize(2400, 2400, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toBuffer()
      return imageBlocks(image, true, path)
    })
    tool(
      'workspace_browser',
      'Use a live Chromium tab. Open a workspace HTML path or ' +
        (workspace.isolated ? 'a loopback URL.' : 'an HTTP(S) URL including LAN and localhost.') +
        ' Omit both to stay on the page. Optionally evaluate a JavaScript expression in the page. Returns the result and viewport screenshot. Canvas changes still need screenshot_frame.',
      browserOptions,
      async (input, signal) => {
        if (input.path && input.url) throw new Error('Choose a path or a URL')
        const { image, text } = await workspace.browse(input, signal, env.CHROME_NO_SANDBOX)
        return imageBlocks(image, true, text)
      },
    )
  }
  tool(
    'workspace_download',
    'Copy a selected file from list_files into the working directory (up to 5 MiB).',
    file.extend({ id: TOOL_SHAPES.read_file.id, scope: fileScopeParameter(runState.fileScope) }),
    async ({ path, id, scope }, signal) => {
      const { bytes } = await readFileBytes({ userId: user, canvasId, scope }, id)
      await access(signal)
      return JSON.stringify(await workspace.write(path, bytes))
    },
  )
  tool(
    'workspace_get_frame',
    'Save current canvas frame HTML to the working directory. Returns the revision for replacing it.',
    file.extend({ frame_id: z.string() }),
    async ({ path, frame_id }) => {
      const f = store.getFrame(frame_id)
      if (!f || f.canvasId !== canvasId || typeof f.html !== 'string')
        throw new Error('Frame unavailable on this canvas')
      return JSON.stringify({
        updatedAt: new Date(f.updatedAt).toISOString(),
        ...(await workspace.write(path, f.html)),
      })
    },
  )
  tool(
    'workspace_upload',
    'Upload a workspace image to this canvas and get its public URL, or use kind=font to add one font face to the canvas font library and get its CSS family.',
    file.extend({ kind: z.enum(['image', 'font']).optional() }),
    async ({ path, kind }, signal) => {
      const font = kind === 'font'
      const required = font ? 'upload_font' : 'upload_asset'
      if (!task.runTools.some((t) => t.name === required)) throw new Error('Tool unavailable for this run.')
      const bytes = await workspace.read(path, font ? MAX_FONT_BYTES : uploadCap({ canvasId, userId: user }).bytes)
      await access(signal)
      const limited = takeUploadSlot(user)
      if (limited) throw new Error(limited)
      if (font) {
        const face = await addCanvasFont(canvasId, { id: user, name: actor.name }, bytes, basename(path))
        return JSON.stringify(uploadedFontResult(face))
      }
      const result = await uploadImage(canvasId, user, actor.name, { bytes })
      if (!result.ok) throw new Error(result.error)
      runState.importedImages.add(result.data.asset_id)
      return JSON.stringify(result.data)
    },
  )
  const create = z
    .object(TOOL_SHAPES.create_frame)
    .omit({ html: true })
    .extend({ path, width: z.number(), height: z.number() })
  const replace = z
    .object(TOOL_SHAPES.set_frame_html)
    .omit({ html: true })
    .extend({ path })
    .required({ if_updated_at: true })
  for (const [name, schema] of [
    ['create_frame', create],
    ['set_frame_html', replace],
  ] as const) {
    const alias = 'workspace_' + name
    if (!task.runTools.some((t) => t.name === name)) continue
    tools.push({
      name: alias,
      description:
        'Use ' +
        name +
        ' from a complete workspace HTML file (up to ' +
        MAX_REWRITE_CHARS +
        ' characters), then check the actual frame with screenshot_frame.',
      input_schema: jsonSchemaOf(schema),
    })
    calls.set(alias, async (block, signal, notify) => {
      // A malformed path or unreadable file is still an attempted frame edit.
      // The canvas dispatcher clears this target only on a successful write.
      delete runState.noChange
      recordFrameWrite(runState, canvasId, name, block.input, true)
      const { path, ...input } = schema.parse(block.input)
      const html = (await workspace.read(path, 4 * MAX_REWRITE_CHARS)).toString()
      await access(signal)
      const out = await task.execute({ ...block, name, input: { ...input, html } }, notify, signal)
      if (out.is_error) throw new Error(String(out.content))
      return out.content
    })
  }
  return {
    tools,
    isolated: workspace.isolated,
    checkpoint: () => workspace.checkpoint?.(),
    async checkExisting() {
      if (!(await workspace.exists()))
        throw new RecoveryError('The Orbit workspace is unavailable. Restore its files before retrying.')
    },
    get active() {
      return workspace.active
    },
    get pendingProcesses() {
      return workspace.pendingProcesses
    },
    close: () => workspace.close(),
    async execute(
      block: Anthropic.ToolUseBlockParam,
      signal: AbortSignal,
      notify?: (note: string) => void,
    ): Promise<Reply> {
      const result = { type: 'tool_result' as const, tool_use_id: block.id }
      let operation: ReturnType<typeof showOperation>
      try {
        if (runState.noChange?.answer) throw new Error('Already answered without changes.')
        await access(signal)
        if (!workspace.active) {
          const started = Date.now()
          await workspace.enter(signal)
          runState.trace?.record('workspace-ready', { durationMs: Date.now() - started })
          await access(signal)
        }
        const target = (block.input as { frame_id?: unknown } | null)?.frame_id
        operation = showOperation(
          canvasId,
          actor,
          block,
          typeof target === 'string' ? target : undefined,
          runState.importedImages.size,
        )
        return { ...result, content: await calls.get(block.name)!(block, signal, notify) }
      } catch (err) {
        if (err instanceof z.ZodError && err.issues.length) {
          const fields = tools.find((t) => t.name === block.name)?.input_schema.properties ?? {}
          runState.trace?.reject(block.id, validationFailure(block.name, fields, err.issues[0]!))
        }
        return { ...result, is_error: true, content: err instanceof Error ? err.message : 'Workspace operation failed' }
      } finally {
        operation?.finish()
      }
    },
  }
}
