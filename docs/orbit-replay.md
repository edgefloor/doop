# Replaying an Orbit canvas run

Use the same recorded inputs to compare changes to draft detection, cursor behavior and the loading handoff. Playback uses the local editor and a simulated room. It never submits a model request, runs recorded tool code or writes to the original canvas.

## Enable on the self-hosted application

Apply migration `0104_orbit_replays` through the usual application startup. Set `TONDO_ORBIT_REPLAY_USER_ID` to the **requesting account's Tondo user ID** on the application service and restart it. Keep the existing private `SECRETS_ENCRYPTION_KEYS`. The built-in development key is ineligible. Leave the user ID blank to stop recording. No worker change is needed.

This captures future resident canvas attempts for that requester, including follow-ups. A canvas owner or shared model credential does not select other users' runs. An external harness exposes only the calls it relays through Tondo. Provider-internal work and actions in unrelated MCP clients are outside this recording.

Treat the recording like a copy of the user's workspace. It can contain prompts, collaborators' designs, source code, images, tool responses and secrets that appear in those responses. The recorder excludes live steering handles and does not subscribe to private model reasoning. The ordinary diagnostics endpoint still returns summaries. There is no HTTP export endpoint.

PostgreSQL stores the attempt ID, canvas ID, start time and part number alongside each compressed, encrypted batch. Batches flush in order at one second or 256 KiB and at run end. Keep old encryption keys available for the seven-day retention period. The application prunes expired batches on startup and hourly. Deleting the canvas cascades to its recordings. Exports and database backups have separate lifetimes.

## Export on the application host

Use the application's environment and working directory. Listing shows UTC start times, canvas IDs and attempt IDs.

```sh
node server/orbit/replayCli.ts list
private_dir=$(mktemp -d)
node server/orbit/replayCli.ts export "$attempt" "$private_dir/run.json"
```

The operator command requires PostgreSQL. It creates a new file with mode 0600. A missing part, unfinished run or 128 MiB uncompressed recording limit fails the normal export. Add `--partial` after the filename for the contiguous prefix of a crashed or incomplete recording. Partial exports end with an explicit incomplete marker. Never publish exports, commit them or place them in served directories.

## Compare locally

Transfer only the requested export over SSH. Verify the source host key first. On the export host, run `shasum -a 256 "$private_dir/run.json"` and keep the digest for comparison. On the development machine, set `source_file` to the SSH host and absolute file path (for example `mini:/private/tmp/example/run.json`) and `digest` to the expected digest. Keep credentials in the SSH agent or interactive prompt.

```sh
(
  set -eu
  umask 077
  dir=$(mktemp -d)
  trap 'rm -f "$dir/run.part"' EXIT
  scp -o StrictHostKeyChecking=yes -- "${source_file:?}" "$dir/run.part"
  actual=$(shasum -a 256 "$dir/run.part" | cut -d ' ' -f 1)
  test "$actual" = "${digest:?}"
  mv "$dir/run.part" "$dir/run.json"
  printf '%s\n' "$dir/run.json"
)
```

Use the printed path for the local comparison. From the repository with its test Chromium installed, run both modes with the same file and viewport.

```sh
export ORBIT_REPLAY_FILE=/private/path/run.json
export ORBIT_REPLAY_MOBILE=1
ORBIT_REPLAY_MODE=recorded bun x vitest run tests/orbitReplay.browser.test.ts --silent=false
ORBIT_REPLAY_MODE=current bun x vitest run tests/orbitReplay.browser.test.ts --silent=false
```

- **recorded** feeds the original agent room messages to the current editor.
- **current** feeds recorded tool input chunks, presence operations and committed frame changes through the current server draft parser and presence code first. It preserves the recorded tool effects and status inputs. It cannot predict how a changed model or tool implementation would respond.

The default speed is 1. Set `ORBIT_REPLAY_SPEED=4` for triage. Use normal speed and set `ORBIT_REPLAY_SHOTS=0` for timing measurements without screenshot overhead. The timeline reports the longest local interval between animation callbacks in milliseconds and its end time in the recorded run. Omit `ORBIT_REPLAY_MOBILE` for desktop. The runner writes a private temporary directory with timestamped PNGs and a timeline of visible labels, draft layer, cursor position and visibility, planned boxes, reservations, frame count, browser errors and local paint acknowledgments. Compare the two directories at the same timestamps. Delete decrypted files and screenshots after the investigation.

Room timestamps are server broadcast times, before connection-specific filtering. Transport latency, camera gestures and device-specific Safari or native iOS rendering are not recorded. The local browser blocks remote requests. In mobile mode, the test browser produces static JPEG previews for recorded frame writes using the canvas tokens and components available at each revision. JavaScript is disabled for this step. These previews exercise the handoff but cannot measure production rendering latency. External images, fonts, scripted content and initially unloaded documents can be missing. The timeline lists the latter under `cold`. Paint acknowledgments are local measurements, not timings from the original device.
