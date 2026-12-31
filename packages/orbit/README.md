# @edgefloor/orbit

Orbit is a standalone Node.js agent harness. It supports authorized tools, resumable history, optional JavaScript execution and a choice of model adapters. The built-in Chat Completions client uses QuickJS for scripts. The model can run locally or on a provider. No Cloudflare account or Tondo server is required.

## Try the CLI

Run `bun run pack:orbit` from the Tondo checkout, then install the tarball in a Node project with `npm install /path/to/edgefloor-orbit-0.1.0.tgz`. Use Node 22.19 or later and a tool-calling model. Replace the example URL and model with your own.

```sh
export ORBIT_URL=http://127.0.0.1:8080/v1/chat/completions
export ORBIT_MODEL=local-model
npx orbit --session planning "Calculate the area of a 390 by 844 frame."
npx orbit --session planning "How much smaller is that than a 430 by 932 frame?"
```

Set `ORBIT_API_KEY` for bearer authentication and `ORBIT_VISION=true` to send tool images to a vision model. Named sessions save private JSON checkpoints under `~/.orbit/sessions` and check the model, URLs and credentials before reusing them. Use a new session when changing connections. Run only one process per session. Without `--session`, history lasts for one invocation. To continue from pending tool results, supply the session name without a prompt.

## Connect tools

For a trusted Streamable HTTP MCP server, install the optional peer with `npm install @modelcontextprotocol/sdk@^1.32.3`. Set `ORBIT_MCP_URL`, an explicit comma-separated `ORBIT_MCP_TOOLS` list and, when needed, `ORBIT_MCP_TOKEN`. For example, with a Tondo agent key in `ORBIT_MCP_TOKEN` and an updated server, run

```sh
export ORBIT_MCP_URL=http://localhost:3000/mcp
export ORBIT_MCP_TOOLS=get_canvas,get_frame,list_files,read_file,copy_image_to_canvas,edit_frame_html,get_frame_screenshot
npx orbit --session design "On canvas CANVAS_ID, replace the heading in Notes with Hours and check the result."
```

The selected tools are available both directly and inside Code Mode. Use direct calls for images. The MCP server enforces the account's permissions. A tool name grants access to all arguments that server accepts for the credential. Give the agent only the tools and account access it needs.

When a successful MCP reply starts with a JSON text block followed by prose, the script receives the parsed value. Orbit sends the model `{ result, notices }` with the script's return value and the tool's accompanying text, even when the script selects just one field. Notices also accompany script errors. Orbit marks truncated notices and counts them toward the 24,000-character result limit. Without notices, the model receives the usual script result. Plain text and multiple independent JSON blocks stay joined, and direct calls keep their content blocks.

With Tondo, `list_files` and `read_file` default to the current canvas. Set `scope` to `account` for your uploads or `workspace` for files on editable canvases in the current workspace. Pass the same scope and a selected image ID to `copy_image_to_canvas` to make that image available on the destination canvas.

## Embed a session

```js
import { Orbit } from '@edgefloor/orbit'

const agent = new Orbit({
  url: process.env.ORBIT_URL,
  model: process.env.ORBIT_MODEL,
  apiKey: process.env.ORBIT_API_KEY,
})
console.log((await agent.run('Pick a name for a small design studio.')).text)
console.log((await agent.run('Use that name in a tagline.')).text)
```

Use `new Orbit({ ...connection, url, model })` with `connection = await connectMcp({ url: mcpUrl, token, tools })` for MCP. Close it in a `finally` block with `await connection.close()`. You can also supply your own tools, system prompt, history and checkpoint callback. The standalone client uses direct tools by default. Supply `codeMode` to enable JavaScript. The MCP connection supplies it automatically and `codeMode: false` disables it.

## Prompt caching

Orbit keeps an opaque `cacheKey` in the conversation checkpoint and passes it to the model adapter
on every turn and retry. Keep stable instructions and tool definitions first. Put changing context
in the user prompt. A key helps routing, but a cache hit still requires a matching prefix.

The built-in adapter sends `prompt_cache_key` to OpenAI and Mistral, and `session_id` to OpenRouter
with automatic caching for Anthropic Claude models. Other endpoints receive no extra fields by
default. For a compatible proxy, set `promptCache: 'key'` or `promptCache: 'openrouter'`. Use
`promptCache: false` to omit these hints. The provider may still cache automatically.

Read `usage` in `onTurn({ usage }, turn)` when available. `inputTokens` includes cache reads and
writes. `outputTokens` counts generated tokens. `cachedInputTokens` and `cacheWriteTokens` are
absent when the provider doesn’t report them.

## Bring your own model adapter

This example uses a scripted model to run two turns without an API account.

```js
import { runAgent } from '@edgefloor/orbit'

const run = await runAgent({
  prompt: 'How many tasks are open?',
  codeMode: {
    tools: [{ name: 'tasks', input_schema: { type: 'object' } }],
    async execute() {
      return [{ open: true }, { open: false }, { open: true }]
    },
  },
  async model({ messages, turn }) {
    if (turn === 1) {
      return {
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            name: 'code_mode',
            id: 'count',
            input: { code: 'return (await tools.tasks({})).filter(t => t.open).length' },
          },
        ],
      }
    }
    const result = messages.at(-1).content[0]
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: result.content }] }
  },
})
console.log(run.stop, run.text) // complete 2
```

## Model and tools

Replace `model` with a callback that sends `messages` and `tools` to your provider and forwards the abort `signal`. Set the system prompt and provider options there. Return a `Turn` with ordered content blocks and a stop reason. The message format follows the Messages API. No provider SDK is required. The loop preserves extra fields such as signed tool metadata.

- Direct calls use top-level `tools` and `execute(call, signal)`. Return `{ content }` or `{ is_error: true, content }` for a recoverable failure. Thrown errors end the run. Use the generic result type for multimodal tool content.
- Code Mode has a separate tool list and `execute(name, input, signal)` returning JSON values. QuickJS scripts call `await tools.name(args)`, inspect `ALL_TOOLS` or `await api('name')`, and return a compact JSON value. Scripts can print with `text(value)` or `console.log(value)`. When there is printed output or a host notice, Orbit returns an object with `result` and the applicable `output` and `notices` fields. Otherwise it returns the JSON value directly. Only a successful program commits `store(key, value)` changes for later `load(key)` calls.
- The host tool executor can call its fourth argument as `notify(text, key)` to replace an earlier notice with the same key before output is collected. Omit the key to keep independent notices. This does not change the script’s `notify(value)` function.
- Hosts using `runAgent` or `runSession` can supply `ScopedCodeMode<T>` for per-program state. Its `begin()` returns an `execute` callback and a `finish` callback. After calls settle, `finish` can attach host-managed media to the result or discard it on failure. A scoped `media(kind, url)` callback can accept images and audio emitted by V8 for inclusion at the next drain or finish. Only values returned by `execute` enter the VM.
- Validate arguments and enforce permissions in both callbacks. Schemas describe tools to the model. The host owns validation and concurrency across sessions. Await each operation. Host writes take effect immediately and survive a script failure.
- A QuickJS script defaults to 15 seconds, a 32 MiB QuickJS heap and 24 host calls including discovery. The same read and write ordering applies across scripts and direct calls. The source and JSON result limits are 32,000 and 24,000 characters. These limits apply per script. Worker threads run within the host process.
- A script can call `yield_control()` to return output while work continues. Set the first line to `// @exec: {"yield_time_ms": 1000}` to limit the initial wait. The model collects new output with `wait({cell_id})` and can pass `terminate: true`. In QuickJS the time limit continues across waits and up to four cells can be open in a run.
- Streaming adapters call `onToolCall(call, prefix)` once per completed item. The prefix contains the ordered response through that call. Orbit awaits `beforeTools` before dispatch. `blocked` sees the prefix. Set `bufferTools: true` for policies that need the entire batch or depend on `priority` ordering. `followUp` can return a reminder after a tool-free response. A refusal always stops. `maxTurns` defaults to 32 per invocation.
- To inspect private streaming input, supply `observeToolInput(tool, turn)` and return a per-item `{ push(delta), dispose() }` parser for tools of interest. Streaming adapters open it through `request.observeToolInput?.(name)` and may send the full private input to `complete(input)` before admission to reconcile missing deltas. Call `dispose(callId)` after reporting a completed item, or `dispose()` on abandonment. For an admitted call, Orbit keeps the observation alive through execution and releases it on settlement or cancellation. Orbit also closes observers on interruption, retry and turn exit. Deltas can contain sensitive data or be abandoned. Never dispatch from them or forward raw source to progress listeners.
- For live progress, streaming adapters can report `onToolStart(name)` and `onToolProgress(name, cumulativeUtf8Bytes)` while receiving input. List any additional provider-managed names in `providerToolNames` for progress only. Orbit sends `tool-draft` and `tool-input` to the host's `onProgress` callback. Drafts can be abandoned. The loop emits `tool-start` on dispatch, including for buffered calls. The built-in Chat Completions adapter only reports dispatch.
- `onCell` reports the observation time, yield and error flags, original script size when supplied, and the cumulative number of host tool calls across waits when available. A script can finish with zero host calls. Only the host dispatcher knows which resources changed. Progress events omit arguments, script contents and results.

## Codex Code Mode

Use Node.js 26.15.1, the version tested with the native host. On Node.js 24.24.0, an HTTP/2 stream can report `ERR_STREAM_PREMATURE_CLOSE` while collecting a yielded cell with `wait`.

For `runAgent` or `runSession` with a Responses adapter, install the optional peer `@openai/codex@0.180.0` including the package for your platform. Set `codeMode.runtime` to `'codex'`. The adapter must map `code_mode` to raw `exec` input and preserve additional `custom_tool_call_output` items with the original call ID. The V8 host runs over private stdio and needs no provider credentials. It supplies its own execution limits. Use a run deadline and enforce permissions in your dispatcher.

Scripts discover tools through `ALL_TOOLS`, call `await tools.name(args)` and print with `text(value)`. `notify(value)` sends additional output. Steering can yield an observation while the cell continues. The V8 session store lasts for one run. A restart loses live cells in both runtimes. Checkpoints retain their identifiers so the next run can report the interruption without replaying the source.

The generated bindings in `src/generated` come from the [Codex protocol at the pinned revision](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/code-mode-protocol/src/grpc/codex.code_mode.v1.proto). To regenerate, place the proto in a temporary directory with `@bufbuild/buf@1.76.0` and `@bufbuild/protoc-gen-es@2.17.0` installed there. Run the following and copy the resulting JS and declaration files into `src/generated` with the upstream LICENSE and NOTICE.

```sh
./node_modules/.bin/buf generate codex.code_mode.v1.proto --template '{"version":"v2","plugins":[{"local":"./node_modules/.bin/protoc-gen-es","out":".","opt":["target=js+dts"]}]}'
```

## Deadlines and cancellation

Pass an absolute deadline in epoch milliseconds to `runAgent({ ...options, signal, deadline })` or
`agent.run(prompt, signal, Date.now() + 60_000)`. The deadline applies to one run. Expiry returns
`stop: 'limit'`. Aborting the caller’s signal returns `stop: 'aborted'`. The first stop wins.

Forward the supplied signal to model and tool requests. A stop interrupts retry delays and signals
active requests, including host calls from Code Mode. Orbit waits for started operations to settle.
An adapter that ignores cancellation can delay the result, so give it its own timeout.

Before admitting a call, Orbit retries interrupted generation at most twice, after one and two seconds.
After admission, a disconnect starts a new request with settled results. If a batch
stops, Orbit keeps completed results, marks undispatched calls as skipped and checkpoints every call
ID in the original order. A started write may have taken effect even if it reported an error. Inspect
the current state before retrying. Resuming the checkpoint sends the results to the model without
replaying the batch.

Independent reads can opt into `parallelRead`. Orbit runs up to three adjacent reads concurrently,
waits for all of them before the next write, and returns results in call order. Duplicate call IDs
fail before dispatch, including on resume. A progress-only response can use `stop_reason: 'continue'`
twice in a row before the run fails.

## Steering and compaction

Supply `steering` to interrupt model generation independently of Stop. Abort its current signal when a direction arrives. In `drain()`, return the accepted messages in order and rotate to a fresh signal. The loop gives each skipped call a result and waits for active operations. Use `seal()` to close intake before accepting the answer. Close intake on failure and cancellation in the caller's cleanup too.

With `toolHistoryLimit`, a `compact(previous, removed, signal)` callback can replace retired exchanges with a rolling summary. Report turn usage and supply `contextWindow` in tokens. The threshold is the lower of `autoCompactTokenLimit` and 90% of the window, counting cached input once and adding estimates for pending output and corrections. The effective full window defaults to 95% and applies even when the automatic threshold excludes the prefix. Provider adapters can supply `compactContext` and replay its opaque `context` in subsequent requests. Optional `asyncCompaction` starts a candidate at 65% of the window. An `omitMedia` callback can replace older images while preserving text and tool IDs. `contextExceeded(error)` can identify a provider context rejection so the loop can shrink the request and retry generation. `beforeModel(history, turns)` sees the resulting checkpoint. Pass a private checkpoint as `resume` to `runSession` to continue without duplicating the current prompt.

## Continue a session

Pass `history: run.history` with the next `prompt`. To persist a session, save the JSON from `onCheckpoint(history)` under a conversation ID scoped to the requester. Orbit awaits the callback after a complete exchange. Restore a checkpoint ending in a user message or tool results by passing `history` without a new prompt. Reattach the model, authorized tools and any host verification state on every invocation.

Checkpoints include tool inputs, outputs, provider metadata and committed QuickJS storage. Treat them as private, set retention limits and avoid forwarding them to a different model account. The host decides where to save them. A checkpoint does not make external writes atomic. Use idempotent writes if the host can crash between a tool call and its checkpoint.

Set `toolHistoryLimit: { textBytes, imageBytes }` to discard the oldest complete tool exchanges
from memory and checkpoints. Orbit preserves the latest batch, user instructions and retired call IDs.
When the host supplies `omitMedia` and images exceed the budget, Orbit drops older media toward 60% of the image limit. This keeps the latest batch and reduces repeated changes to the cached prefix. `onMediaTrim` reports the number of affected exchanges and image bytes removed.
The limits count serialized text and base64 image data separately. They do not measure model tokens.
The default keeps all exchanges.

## Accepting replies in a shared application

Use `runSession` with the same model and tool callbacks as `runAgent` when the host verifies work
before accepting it. Supply `session: { store, prompt }` with the public user text. The top-level
`prompt` may include private context. Bind `store.load()` and `store.save(snapshot)` to one authorized
thread. They read and write a versioned JSON string. Return `undefined` for a new conversation.
After verification, call `await result.commit(publicReply)`. Without that call the stored thread stays
unchanged. Orbit keeps the opening and latest exchange and fills a 64 KiB text budget with
recent whole exchanges. A long opening or latest exchange can exceed the budget. This snapshot omits
tool traffic, private context and script storage. Use full checkpoints for resuming a pending tool run.
