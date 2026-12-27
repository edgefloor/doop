# Tondo CLI

[← Tondo](../README.md) · [Agent keys](mcp.md#headless-agents-agent-keys)

Work with canvas frames and components as local files. The CLI talks to the same server as the web editor. Existing `.doop` projects, the `doop` command alias in the npm package and `DOOP_*` environment variables remain supported.

## Install from source

From the repository root, run `bun install --frozen-lockfile`, `bun run pack:cli` and `npm install --global ./cli/dist`. Run `tondo --version` to confirm installation.

You can also download `/cli/tondo.mjs` from a trusted self-hosted build and run it with Node. The hosted web-only build omits CLI downloads.

## Sign in

Set `DOOP_SERVER` to your own origin. Local development uses port 4300 and the Compose installation uses port 4400.

```sh
export DOOP_SERVER=http://localhost:4400
tondo login
```

This opens your browser. Sign in to Tondo if you aren't, press **Connect the CLI**, and the terminal finishes by
itself. The CLI is handed an agent key named after your machine (`Tondo CLI on design-laptop`), saved in
`~/.config/doop/credentials.json`. It shows up, and can be revoked, under **Settings → Agent keys**.

`tondo logout` deletes that key again.

On a machine with no browser (over SSH, in a container), `tondo login --no-browser` prints a link to open on
any device and takes the code the page shows.

For CI, or anywhere nobody is there to approve, use an agent key directly. Make one under **Settings → Agent
keys**, then either save it or pass it in the environment:

```bash
tondo login --key dpk_…              # saved for the specified origin
export DOOP_API_KEY=dpk_…           # nothing is written to disk
```

For a self-hosted server, name it: `tondo login --server https://tondo.example.com`, or set `DOOP_SERVER`.

| Variable          | What it sets                                                        |
| ----------------- | ------------------------------------------------------------------- |
| `DOOP_API_KEY`    | The agent key                                                       |
| `DOOP_SERVER`     | Server origin for sign-in and agent keys                            |
| `DOOP_AGENT_NAME` | The name people see beside the work (default: the agent's own name) |

A key passed with `--key` or in the environment requires an explicit `DOOP_SERVER` or `--server`. It is never sent to a server that only a repository's `.doop/config.json` or a
canvas URL names, so a cloned repository cannot collect it. A key saved with `tondo login` belongs to the server
it was saved for.

## The loop

```bash
tondo link "Onboarding v2"           # or a canvas id or URL; --create "Name" makes one
tondo pull                           # frames -> designs/*.html, components -> designs/components/
# edit the files
tondo push                           # changed files -> the canvas, live for everyone watching
tondo screenshot designs/hero.html   # prints the path to the frame JPEG
tondo wait                           # blocks until a person leaves feedback or a comment
```

A new design is a new file:

```bash
tondo push designs/pricing.html --width 1440 --height 900
```

`tondo link` writes `.doop/config.json`, which is meant to be committed so everyone on the repository works on
the same canvas. `.doop/state.json` and the generated files beside it are ignored by git.

To tell the coding agents that work in a repository about Tondo, run `tondo init`: it adds a short block to
`AGENTS.md` and, with `--skill` or in a repository set up for Claude, a Claude Code skill. Both point the agent
at `tondo guide`, which explains the loop and Tondo's design conventions.

`tondo wait` remembers the newest comment it has seen in `.doop/state.json`, so a comment left while the agent
was busy is the first thing the next `tondo wait` reports.

## Conflicts

People edit the same canvas while an agent works. A push carries the version of the frame the file came from,
and the server refuses it (exit code 3) if somebody changed the frame's HTML since:

```bash
tondo diff designs/hero.html            # what differs
tondo pull designs/hero.html --force    # take the canvas
tondo push designs/hero.html --force    # take the file
```

A comment on an element counts as a change, because it adds an id to the markup that an older file would strip.
A frame that was only renamed, moved or approved is not a conflict.

## Components

Each component on the canvas is three files in `designs/components/`:

| File          | Holds                           |
| ------------- | ------------------------------- |
| `button.html` | The template, one root element  |
| `button.css`  | Its rules                       |
| `button.json` | Its name, description and props |

Edit them and `tondo push`: every instance on the canvas follows. A new component is a new `.html` there, pushed
by path. In a frame, an instance is a `<doop-use component="Button" label="Save">` tag, so a frame file opened
in a browser does not show its components. To see the real page:

```bash
tondo screenshot designs/hero.html   # a JPEG of the rendered frame
tondo screenshot designs/hero.html --delay-ms 1500   # capture 1.5 seconds into playback
tondo expand designs/hero.html       # the frame with components and tokens written out, in .doop/expanded/
```

Frame screenshots use JPEG. By default, Tondo waits 120 ms after the frame and fonts load and
finishes one-shot animations before capture. To capture an animation in progress, set `--delay-ms`
to a whole number from 0 to 10000. This replaces the default wait and lets animations play naturally.
Each timed capture starts a fresh render, so the timing is approximate.

Component previews use PNG and do not accept `--delay-ms`.

The expanded file is for reading and for implementing a design as code. It is generated: `tondo push` refuses
it. `tondo pull --ready --expand` fetches the frames a person marked ready for dev together with their expanded
form.

## Commands

| Command                         | What it does                                                        |
| ------------------------------- | ------------------------------------------------------------------- |
| `login`, `logout`, `whoami`     | The saved key, and the account and canvas in use                    |
| `canvases`, `link`              | List canvases; link this directory to one                           |
| `init`                          | Tell the repository's coding agents about Tondo                     |
| `guide [topic]`                 | How to design in Tondo                                              |
| `frames [--ready]`              | The frames on the canvas                                            |
| `pull`, `push`, `diff`          | Frames and components to and from local files                       |
| `screenshot`, `inspect`         | Frame JPEGs, component PNGs and layout diagnostics                  |
| `expand`                        | A frame as it renders, in a file a browser opens                    |
| `export`                        | Frames as PNG, JPG or one PDF                                       |
| `wait`                          | Block until a person leaves feedback or a comment                   |
| `status "<one line>"`           | Show people what the agent is working on                            |
| `tokens pull`, `tokens push`    | Design tokens as JSON, CSS, Tailwind or markdown; push only changes |
| `asset upload <file or URL>…`   | Upload images and print their URLs                                  |
| `tools [name]`, `call <tool> …` | List the MCP tools; run any of them                                 |

`tondo <command> --help` shows a command's options. Every command takes `--json` for one JSON document on
stdout (`ok`, `data`, and `warnings`, `notes` and `feedback` when there are any).

`tondo call` reaches everything without a command of its own. Arguments are `key=text` (always a string),
`key:=json` for a number, boolean or list, `key@=file` for a file's contents, or one JSON object; the canvas
and the agent's name are filled in:

```bash
tondo call search_icons query=arrow
tondo call reply_to_comment comment_id=abc123 text="Done"
tondo call get_frame_screenshot frame_id=Wuszc9yhNj scale:=2
```

### Exit codes

| Code | Meaning                               |
| ---- | ------------------------------------- |
| 0    | Done                                  |
| 1    | Failed                                |
| 2    | Wrong usage                           |
| 3    | Conflict with the canvas              |
| 4    | Not signed in, or the key was refused |
| 5    | Not found                             |
| 6    | `tondo wait` timed out                |

## In CI

Install the package from this checkout first. Set `DOOP_SERVER` to the deployment origin for both steps.

```yaml
- run: tondo tokens push tokens.json
  env:
    DOOP_SERVER: ${{ vars.TONDO_ORIGIN }}
    DOOP_API_KEY: ${{ secrets.DOOP_API_KEY }}
- run: tondo export --all --format png -o public/designs
  env:
    DOOP_SERVER: ${{ vars.TONDO_ORIGIN }}
    DOOP_API_KEY: ${{ secrets.DOOP_API_KEY }}
```

`tondo inspect <frame> --fail-on-problems` exits 1 when a frame has content past its edge, clipped text or
overlapping elements.

## The agent API

Frame HTML travels over three endpoints, which a script can call without the CLI. They take an agent key as a
bearer token and nothing else. The name in `Doop-Agent` is the one people see beside the work.

```bash
# read: the body is the HTML, the ETag is the frame's version
curl -H "Authorization: Bearer $DOOP_API_KEY" -i https://tondo.example.com/api/v1/frames/<frame id>/html

# replace, only while the frame is still at that version
curl -X PUT -H "Authorization: Bearer $DOOP_API_KEY" -H "Doop-Agent: CI" \
     -H 'Content-Type: text/html' -H 'If-Match: "<version>"' \
     --data-binary @hero.html https://tondo.example.com/api/v1/frames/<frame id>/html

# create
curl -X POST -H "Authorization: Bearer $DOOP_API_KEY" -H 'Content-Type: text/html' \
     --data-binary @hero.html \
     'https://tondo.example.com/api/v1/canvases/<canvas id>/frames?name=Hero&width=1440&height=900'
```

`GET …/html?form=rendered` answers the frame as it renders, with components and token values written out.

A write answers JSON: the `frame` (with its new `version`), `html_changed` when the canvas stored the markup
differently than it was sent, `warnings` for what could not be done as written (an instance of a component that
does not exist), `notes`, and the `feedback` people left for the agent.

| Status | `error.code`   | When                                                              |
| ------ | -------------- | ----------------------------------------------------------------- |
| 400    | `invalid`      | The body is not HTML, a frame has no name, or `If-Match` is wrong |
| 401    | `unauthorized` | No agent key, or one that was revoked                             |
| 403    | `forbidden`    | The account may read the canvas but not change it                 |
| 404    | `not_found`    | No such frame or canvas for this account                          |
| 409    | `conflict`     | The frame moved past `If-Match`; `error.frame` is the frame now   |
| 413    | `too_large`    | More than 10 MB of HTML                                           |
| 422    | `refused`      | The HTML embeds base64 data; upload the file as an asset instead  |

Everything else an agent does (components, tokens, screenshots, comments) goes through the
[MCP tools](architecture/mcp.md), which `tondo call` runs.
