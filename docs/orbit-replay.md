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

Move the export privately to the development machine. From the repository with its test Chromium installed, run both modes with the same file and viewport.

```sh
export ORBIT_REPLAY_FILE=/private/path/run.json
export ORBIT_REPLAY_MOBILE=1
ORBIT_REPLAY_MODE=recorded bun x vitest run tests/orbitReplay.browser.test.ts --silent=false
ORBIT_REPLAY_MODE=current bun x vitest run tests/orbitReplay.browser.test.ts --silent=false
```

- **recorded** feeds the original agent room messages to the current editor.
- **current** feeds recorded tool input chunks, presence operations and committed frame changes through the current server draft parser and presence code first. It preserves the recorded tool effects and status inputs. It cannot predict how a changed model or tool implementation would respond.

The default speed is 1. Set `ORBIT_REPLAY_SPEED=4` for triage. Use normal speed for handoff timing. Omit `ORBIT_REPLAY_MOBILE` for desktop. The runner writes a private temporary directory with timestamped PNGs and a timeline of visible labels, draft layer, cursor, reservations, frame count and local paint acknowledgments. Compare the two directories at the same timestamps. Delete decrypted files and screenshots after the investigation.

Room timestamps are server broadcast times, before connection-specific filtering. Transport latency, camera gestures and device-specific Safari or native iOS rendering are not recorded. The local browser blocks remote requests. Images requiring a remote asset, server-generated previews and initially unloaded frame documents can be missing. The timeline lists the latter under `cold`. Paint acknowledgments are local measurements, not timings from the original device.
