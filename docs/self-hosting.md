# Self-hosting Tondo

[← Tondo](../README.md)

This guide covers the default web installation (`TONDO_HOSTED=false`). For Whop membership enforcement and sponsored seats, use the [hosted deployment guide](../TONDO.md) with a separate database.

## Upgrade an existing installation

1. Record the current image or commit, application origin, Compose project name, volume mounts, environment and proxy routes. Keep a copy of the running configuration and secrets outside the repository.
2. Pause writes. Back up PostgreSQL and uploaded files together. For embedded PGlite, stop the process and wait for it to exit before copying `data/pg`. Verify you can restore the backup.
3. Build from [this fork](https://github.com/edgefloor/tondo) with `TONDO_HOSTED=false`. Keep the existing database, mounted storage, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and encryption keys. Follow the [breaking upgrade guide](tondo-upgrade.md) to reconnect your existing volume and migrate saved designs.
4. Start the new server and let migrations finish. Check `/healthz` and confirm `/api/tondo` reports `"hosted": false`. Check sign-in, an existing canvas, a saved edit, uploaded images, live updates and a connected MCP client before reopening traffic.
5. For rollback, stop the new server and use the exact previous image, configuration and compatible data backup. The Git tag `pre-tondo` identifies the source before the fork's first release. Your previous deployment may be on a different revision.

## Production without Docker

Install the Node version in [`.node-version`](../.node-version) and the Bun version in [`package.json`](../package.json). Run `bun install --frozen-lockfile` and `bun run build`. Set your production environment before starting the process with `bun run start`.

The web server listens on port 4400 by default. Forward the whole origin, including WebSocket upgrades and OAuth discovery routes. Use a persistent `DATABASE_URL` for Postgres or persist the local data directory for PGlite. See the [configuration template](../.env.example) for storage, SMTP, sign-in and model options.

## Managed Orbit workspaces

Start on a test engine. The [worker overlay](../docker-compose.orbit-worker.yml) gives the worker control of Docker. Use a dedicated machine or VM and engine for untrusted workloads. The web app, provider CLIs and disposable guests must never receive the Docker socket. See [Docker daemon security](https://docs.docker.com/engine/security/) and the [gVisor security model](https://gvisor.dev/docs/architecture_guide/security/).

1. On the dedicated Linux VM, install Docker Engine with Compose and [register gVisor as `runsc`](https://gvisor.dev/docs/user_guide/install/). From the repository root, verify the target engine before attaching a real account.

   ```sh
   workers/orbit/verify.sh
   ```

   The script builds both images under temporary tags, runs the controller with a temporary store and removes its tags on exit. It checks guest isolation, storage enforcement, browser capture, private file restore, revocation and cleanup. It requires no application database, installed Node.js or provider account. A successful run prints `Orbit smoke passed runsc`. Check host CPU, memory, swap and PID limit support with `docker info` before rollout.

   For a trusted Docker Desktop test only, build the guest as shown below and run `ORBIT_TRUSTED_DOCKER=1 node workers/orbit/smoke.ts` with Node 26. This uses ordinary Docker with `runc`. Repeat the default preflight on the Linux deployment engine before onboarding users.

   ```sh
   docker build -f workers/orbit/Dockerfile --target guest -t tondo-orbit-guest:1 .
   ```

2. Obtain the exact Tondo account ID from `user.id` in the signed-in response to `/api/auth/get-session`. Remove that account's direct host grant. Keep worker configuration in a private environment file outside version control. Generate each token independently with `openssl rand -hex 32`. For the single-engine Compose test, set these values alongside the existing deployment variables.

   ```dotenv
   ORBIT_USERS='["account-id"]'
   ORBIT_WORKER_TOKEN=<random-hex>
   ```

   Only for trusted Docker Desktop testing, also set `ORBIT_TRUSTED_DOCKER=1` and `ORBIT_RUNTIME=runc`. Both sides must agree. Keep the existing Compose project name and database settings.

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.orbit-worker.yml config --quiet
   docker compose -f docker-compose.yml -f docker-compose.orbit-worker.yml up -d --build
   ```

3. For a separate worker VM, skip the single-engine overlay. On the VM, store `ORBIT_WORKER_ID=worker-1` and a new `ORBIT_WORKER_TOKEN` in a private, mode 0600 environment file. After the preflight, build the release guest and start the [standalone controller](../docker-compose.orbit-vm.yml).

   ```sh
   docker build -f workers/orbit/Dockerfile --target guest -t tondo-orbit-guest:1 .
   docker compose --env-file /etc/tondo/orbit.env -f docker-compose.orbit-vm.yml up -d --build
   docker compose --env-file /etc/tondo/orbit.env -f docker-compose.orbit-vm.yml logs --tail=20 orbit-worker
   ```

   Check for `Orbit worker ready worker-1 runsc`. The controller binds to localhost on port 4402 and stores its files in the Compose volume `orbit-data`. Route a private HTTPS origin on the VM to that port, allowing only the Tondo server. Support requests up to 48 MiB and timeouts of at least 105 seconds. Keep authorization headers and request bodies out of logs. Run one controller per engine label and data directory. Configure the web app with the base Compose file alone and the following mapping. Each worker needs a unique ID, origin, token and set of accounts.

   ```dotenv
   TONDO_ORBIT_WORKERS='[{"id":"worker-1","url":"https://worker.internal","token":"<random-hex>","users":["account-id"],"runtime":"runsc"}]'
   ```

4. On a disposable canvas, have the assigned user run a shell command, save a file and inspect a local HTML file. Ask for the file in a reply. Check status and download in Settings → Orbit. Verify a second account cannot see the first account's files. Stop an active workspace, test revocation and restore, and verify deletion. Check the [execution and recovery boundaries](architecture/orbit-sandboxes.md) before rollout.

For the first migration, keep the current server available for rollback. Pause intake, drain jobs and take a consistent backup of the application database, uploads, private configuration, credentials and any host workspace directories. Restore to a private staging origin with outbound jobs disabled and verify an existing canvas and its assets before enabling the test account. Avoid running two job consumers against the same production state. Switch traffic only after staging checks pass and any final writes are synchronized.

To roll back, stop new work, drain or stop active leases, back up worker data and Tondo together, remove the mapping or overlay, then restart Tondo. Preserve the worker volume. Existing direct-host directories remain separate. Changing the backend will pause recovery of affected tasks.

### Maintaining a worker

In the administrator view under **Manage all**, use **Download run diagnostics** to match a slow or interrupted run to the short attempt ID in recent worker activity. The export is also available to signed-in administrators at `GET /api/orbit/diagnostics`. The download includes redacted tool calls, failure details and the structure of Code Mode scripts. Migration `0103_orbit_diagnostics` keeps up to 100 attempts for 24 hours across restarts. The server batches writes once a second and flushes on graceful shutdown. A crash or database outage can leave recent events out of the export. See [operational data](architecture/orbit-sandboxes.md#operational-data) for the recorded fields and limits.

1. Pause incoming jobs at the application during maintenance. Select **Pause new workspaces** on the worker. Already admitted leases and queued work can finish. A new lease, including an idle run trying to reopen its files, will be rejected during the pause. The pause applies to this worker process until resumed or restarted.
2. Wait until all workspaces are suspended. Stop the worker and keep the original volume intact. Back up Tondo's database and uploads at the same maintenance point. Keep provider home volumes private and separate.
3. With Node 26 and read access to the stopped worker store, use the [snapshot utility](../workers/orbit/snapshot.ts) to copy the database and its referenced archives into a **new** directory. Run it again to restore into another new directory. Use paths on a protected filesystem with enough free space for both copies.

```sh
node workers/orbit/snapshot.ts /srv/orbit/data /srv/backups/orbit-before-upgrade
node workers/orbit/snapshot.ts /srv/backups/orbit-before-upgrade /srv/orbit/restored
```

The utility checks SQLite integrity, archive sizes and existing checksums. It assigns checksums to legacy archives in the copy. Never extract guest files on the host. A failed check means the copy cannot be used. Keep the original data and check disk capacity and the last known good backup.

4. Start one controller against the restored directory with the original worker identity, runtime and guest image. Verify account assignments, blocked users, quotas and a known file in a disposable conversation before accepting traffic. A backup does not restore running processes or browser tabs.
5. For rollback to a worker predating checksum-based archives, use the untouched pre-upgrade volume and matching application backup. The old binary cannot locate the new archive generations.

## Managed CLI accounts

Native Orbit can use a managed workspace with its existing model connection. A separate CLI worker is optional. For a self-hosted CLI, build one provider per image using `workers/harness/Dockerfile`. Give each person a dedicated container, unique token, private home volume and their own official CLI sign-in. Keep these credential-bearing containers separate from the workspace worker and guests.

```sh
docker build -f workers/harness/Dockerfile --build-arg HARNESS_PROVIDER=codex-cloud -t tondo-codex:1 .
docker volume create tondo-codex-alice
docker run --rm -it --mount source=tondo-codex-alice,target=/home/node tondo-codex:1 codex login --device-auth
docker run -d --name tondo-codex-alice --init --restart unless-stopped \
  --env-file /secure/tondo-codex-alice.env --mount source=tondo-codex-alice,target=/home/node \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=512m --cap-drop ALL \
  --security-opt no-new-privileges --memory 2g --cpus 2 --pids-limit 128 \
  -p 127.0.0.1:4401:4401 tondo-codex:1
```

The example binds to host loopback for a same-host dispatcher or private HTTPS proxy. Set `HARNESS_TOKEN` to a new random secret and `TONDO_ORIGIN` to the reachable Tondo HTTPS origin in the private worker env file. The worker needs access to its provider and Tondo. Configure the app with its own assignment.

```dotenv
TONDO_MANAGED_HARNESSES='{"account-id":{"provider":"codex-cloud","url":"https://cli-alice.internal","token":"<different-random-hex>"}}'
```

The image and mapping must agree. Codex uses GPT-6.3 Astra High. The other build values are `claude-cloud` and `gemini-cloud`. Use the corresponding CLI for sign-in. Existing [Gemini pilot](gemini-cloud-pilot.md) installations can keep their old variable until switching the whole mapping. Set only one mapping. Assigned accounts use the selected CLI for resident work. Each worker takes one job at a time. Busy, failed and interrupted CLI jobs need manual retry. Check completed edits first. Desktop connections keep their own tools. Stop a CLI container and remove its assignment to withdraw CLI access. Workspace suspension only revokes the separate execution service.

## Direct host tools for Orbit

This optional mode is for a trusted operator on a self-hosted installation. It gives native Orbit shell commands, persistent files, image inspection and a live local Chromium tab. Commands have the filesystem and network access of the Tondo OS account, including reachable LAN services. A site, package or file can influence the model. The selected model provider can receive file contents, command results and screenshots. Use this only where you trust the operator and accept that access. The working directory provides no isolation.

1. Sign in as the operator. Read just `user.id` from the signed-in response to `/api/auth/get-session`. Keep the rest of the session private.
2. Set `TONDO_ORBIT_HOST_USER_ID` to that exact ID. Leave it unset to disable host tools. Keep `TONDO_ORBIT_ENABLED=true`. Hosted membership deployments always disable host tools.
3. For a Linux service, run Tondo under a non-root account. Provide a writable persistent directory outside public files with `TONDO_ORBIT_HOST_DIR` (default `data/orbit-workspaces`). Put the tools you want on the service PATH. Set `CHROME_PATH` if Chromium is outside the usual locations. Restart Tondo.
4. For Compose, use the [host override](../docker-compose.orbit-host.yml) with the normal Compose file. It selects a non-root image with Chromium, Node, Bun, Git, curl and Python in the same service and adds a persistent workspace volume. Existing assets must be writable by the image's `node` user (UID 1000). Check permissions and back up the assets before switching. Commands run inside the application container.

```sh
docker compose -f docker-compose.yml -f docker-compose.orbit-host.yml up -d --build
```

Choose an Orbit model and submit a fresh request in the canvas. Reply on the completed card to reuse its files. The browser and processes last for one run. Stop ends tracked commands, while files and saved canvas changes remain. To disable access, unset the ID and restart the service or return to the base Compose configuration. Workspace files and logs persist until you remove them. See [workspace operation and limits](architecture/orbit-sandboxes.md).

## Accounts

The web app requires an account (better-auth, email/password — open signup). Your account
name is your identity everywhere: cursors, presence, the activity feed, and feedback
attribution are all server-authoritative from the session, and the WebSocket rejects
unauthenticated joins. **Canvases are private by default**, Figma-style: only the owner
and people they invite (Share → invite by email, existing Tondo accounts) can open one.
The Share modal also sets what anyone with the link gets: nothing (invite-only, the
default), **view**, **comment** or **edit**. From the same modal an owner can file the canvas
in a workspace or list it in the **Community** gallery (`/community`), where signed-in people
browse published canvases and copy them into their own. Your home screen lists
your own canvases plus ones shared with you (plus unowned legacy ones, claimable there).
Agents connected over MCP act under the account that approved them and get exactly that
user's access.

With SMTP configured (`SMTP_HOST` etc. — see [.env.example](../.env.example)), signups require email
verification and "forgot password" sends real reset links. Without it, signup stays open and every
email is printed to the server log, links included — the flows still work in development.

Set `SIGNUP_EMAIL_DOMAINS=example.com` to restrict new accounts to one email domain, or use a
comma-separated list for several domains. Matching is case-insensitive and exact; existing accounts
are unaffected. Leave it unset to keep public signup open.

Set `REQUIRE_EMAIL_VERIFICATION=false` to let people in before they verify — the link is still
emailed, it just stops gating sign-in. Admin promotion is deliberately not part of that trade:
`ADMIN_EMAILS` only ever promotes a verified address (see below).

If signup or password reset hangs, check the SMTP host and port. Confirm that your hosting provider allows outbound mail on that port.

Env: `BETTER_AUTH_SECRET` (required in production), `TRUSTED_ORIGINS` (comma-separated,
defaults to the localhost dev origins).

### Instance admins

`ADMIN_EMAILS` (comma-separated) names the accounts that get the `admin` role, applied at
signup, on email verification, and at boot — so you can name an admin before or after they
have an account. **This requires SMTP in production**: an address only identifies someone
once they have proven they own it, and without a mailer signup is open, so anyone could sign
up as your address and take the role with it. A production instance without SMTP promotes
nobody and warns at boot; set the role directly in the database if that is your setup.
Admins get `/admin`: every canvas and account on the instance, and "view as", which hands
them a real but **read-only** 15-minute session as that user. Being an admin does not widen
canvas access itself: the gate in [`server/access.ts`](../server/access.ts) is shared with MCP,
so a privileged read there would give every agent holding an admin's token the run of the
instance. View-as sessions cannot write, cannot connect agents, and record who is behind
them in `session.impersonated_by`.

### Sign-in methods and account linking

Use `ACCESS_PROVIDER=none` for an independent install. Passwords are enabled by default. Add any of the providers below. For optional Whop sign-in, set `WHOP_CLIENT_ID` and register `<BETTER_AUTH_URL>/api/auth/callback/whop`. This requires no subscription. The [Whop deployment guide](../TONDO.md) covers membership checks.

Under **Settings → Your account → Connected accounts**, people can add a provider while signed in, even with a different verified provider email address. Each external identity belongs to one Tondo account. Disconnecting requires a recent session and another usable sign-in method. In membership mode the Whop connection stays attached to protect seats and grants.

With `AUTH_AUTO_LINK_VERIFIED_EMAIL=true` (default), a first provider sign-in can link to an existing account when both sides have verified the same email. Set it to `false` to require explicit linking. If SMTP is unavailable or the local address is unverified, sign in with the existing method and connect the provider from Settings. Connect accounts **before** disabling an old sign-in method. Tondo never merges separate user records.

Set `AUTH_EMAIL_PASSWORD=false` to disable password sign-in, registration and resets. Test a provider login first and make sure administrators have an alternative. Admin → Sign-in can separately disable new password registrations while retaining existing logins.

### SSO (OIDC)

Set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` together. Use an HTTPS issuer with discovery, PKCE and signed ID tokens. HTTP is allowed on loopback for local testing. The provider must supply a stable subject and an email. `OIDC_SCOPES` defaults to `openid email profile`. `OIDC_PROVIDER_NAME` defaults to `SSO` and sets the button label. Register `<BETTER_AUTH_URL>/api/auth/oauth2/callback/oidc` as the redirect URI.

Tondo pins one issuer per database to keep subjects tied to their original provider. On upgrade, start with the existing issuer. Changing it later requires a deliberate identity migration. Administrator access follows the existing `ADMIN_EMAILS` policy. See [.env.example](../.env.example) for the full configuration.

### Sign in with Google

Optional, alongside email/password and SSO. Create an OAuth client (Web application) in
the [Google Cloud console](https://console.cloud.google.com/apis/credentials), add
`<BETTER_AUTH_URL>/api/auth/callback/google` as an authorised redirect URI, and set
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` together (one without the other refuses to
boot). The login page shows a "Sign in with Google" button whenever both are set. Account
linking and admin promotion follow the same rules as SSO above; `SIGNUP_EMAIL_DOMAINS`
applies to Google (and SSO) sign-ups exactly as it does to email/password.

### Sign in with Microsoft

Same shape as Google. Register an app in [Microsoft Entra](https://entra.microsoft.com)
(App registrations, platform Web) with `<BETTER_AUTH_URL>/api/auth/callback/microsoft` as a
redirect URI, create a client secret, and set `MICROSOFT_CLIENT_ID` and
`MICROSOFT_CLIENT_SECRET` together. `MICROSOFT_TENANT_ID` (default `common`, any Microsoft
account) can be `organizations`, `consumers`, or your tenant id to make the button an
org-only door. For account linking, configure Microsoft to include the verified
email claim for the sign-in address. The local email must also be verified for automatic
linking. See the [linking policy](#sign-in-methods-and-account-linking).

### Sign in with GitHub

Same shape as Google. Register an OAuth app under
[GitHub developer settings](https://github.com/settings/developers) with
`<BETTER_AUTH_URL>/api/auth/callback/github` as the authorization callback URL, generate a
client secret, and set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` together. It is a
separate app from the `GITHUB_APP_*` GitHub App that imports repositories. Tondo takes the
account's primary GitHub address (the `user:email` scope), not the one shown on the public
profile, and requires both GitHub and Tondo to verify that address for automatic linking. Everything
else (allowlist, admin promotion) follows the SSO rules above.

### Sign in with Apple

Two independent halves, documented in [.env.example](../.env.example). For the web button,
register a Services ID with Sign in with Apple enabled and
`<BETTER_AUTH_URL>/api/auth/callback/apple` as a return URL, then set `APPLE_CLIENT_ID` (the
Services ID) and `APPLE_CLIENT_SECRET` (the client-secret JWT signed with your Sign in with
Apple key, which Apple caps at six months) together. For the iOS app, set
`APPLE_APP_BUNDLE_IDENTIFIER` to the app's bundle id: the app shows the native Sign in with
Apple button and posts the identity token Apple issues for that bundle id to
`/api/auth/sign-in/social`, which the server verifies against Apple's keys. Apple only sends
the person's name on their first sign-in, so the app forwards it then; a later sign-in from a
fresh install leaves the name as stored. Linking and admin promotion follow the SSO rules
above. Apple's "Hide My Email" addresses are on `privaterelay.appleid.com`, which
`SIGNUP_EMAIL_DOMAINS` rejects unless listed.

## Environment variables

Every variable is optional except the two marked required in production. Each one is declared and
validated once at boot ([`server/env.ts`](../server/env.ts)) and documented in
[`.env.example`](../.env.example), which also lists endpoint overrides and other rarely needed knobs.

The server listens on port `4400` on all interfaces by default (IPv6 when available, otherwise IPv4;
most operating systems also accept IPv4 on the default IPv6 listener). Set `HOST=127.0.0.1` to restrict
it to local IPv4 connections, or `HOST=::1` for local IPv6, and `PORT` to change the listening port.

This is the short list a self-hoster usually touches:

| What               | Variables                                                                                                                                                            | Without them                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Core               | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (both required in production), `DATABASE_URL`, `TRUSTED_ORIGINS`, `HOST`, `PORT`                                             | Embedded PGlite in `data/pg`, localhost origins                                    |
| Sign-in            | `OIDC_*`, `GOOGLE_*`, `MICROSOFT_*`, `APPLE_*`, `SIGNUP_EMAIL_DOMAINS`, `ADMIN_EMAILS` ([Accounts](#accounts))                                                       | Email/password only, open signup                                                   |
| Email              | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `EMAIL_FROM`, `REQUIRE_EMAIL_VERIFICATION`                                                        | Emails print to the server log; no verification                                    |
| Object storage     | `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `ENDPOINT`, `REGION` (any S3-compatible store)                                                                       | Uploaded assets stored under `data/assets`                                         |
| Orbit              | `ANTHROPIC_API_KEY`, `RESIDENT_TASK_LIMIT`, `TONDO_AGENT_*`, `AZURE_OPENAI_*` ([Orbit](orbit.md))                                                                    | Runs only on accounts users connect                                                |
| Image generation   | `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ARK_API_KEY` (Seedream), `TONDO_IMAGE_MODEL`                                                                                    | Runs only on accounts users connect; Seedream off                                  |
| Agent search tools | `PEXELS_API_KEY` (photos), `BRANDFETCH_CLIENT_ID` (logos), `BACKGROUNDS_ORIGIN`, `CONTEXT_DEV_API_KEY`                                                               | No photo search; open-source and favicon logos; local Chromium                     |
| Screenshots        | `CHROME_PATH`, `CHROME_NO_SANDBOX` (the Docker image sets both up)                                                                                                   | Auto-detected Chrome/Chromium                                                      |
| Integrations       | `META_APP_ID`/`_SECRET`, `LINEAR_*` ([setup](linear.md)), `SLACK_*` ([setup](slack.md)), `GITHUB_APP_*`                                                              | That integration is unavailable; GitHub import uses a personal token               |
| Billing            | `STRIPE_SECRET_KEY`, `STRIPE_PRICE_TEAM_*`, `STRIPE_WEBHOOK_SECRET`                                                                                                  | Billing off, every workspace active                                                |
| Rate limits        | `MCP_UPLOADS_PER_MIN`, `MCP_SEARCHES_PER_MIN`, `MCP_GENERATIONS_PER_MIN`, `MCP_IMPORTS_PER_MIN`, `SYNC_INGESTS_PER_MIN`, `PREVIEW_RENDERS_PER_MIN`, `SYNC_FREEZE_MS` | Defaults sized for the hosted service; requests over a cap get `429`               |
| Webhooks           | `WEBHOOK_ALLOW_PRIVATE_URLS` ([webhooks](webhooks.md))                                                                                                               | Webhook URLs on private networks are refused                                       |
| Analytics          | `VITE_POSTHOG_KEY` (build time: a Docker build `ARG`), `POSTHOG_KEY`, `POSTHOG_*_HOST`                                                                               | No analytics; when set, the browser reports through the same-origin `/relay` proxy |
| iOS push           | `TONDO_APNS_TEAM_ID`, `TONDO_APNS_KEY_ID`, `TONDO_APNS_PRIVATE_KEY`, `TONDO_APNS_BUNDLE_ID`                                                                          | No Live Activity pushes; the app polls                                             |
| Gemini cloud pilot | `TONDO_GEMINI_CLOUD_WORKERS` ([pilot guide](gemini-cloud-pilot.md))                                                                                                  | Off                                                                                |

## Optional canvas actors

Tondo stores canvases in Postgres or the embedded PGlite database by default. An opted-in
account's new canvases can keep frames, component definitions, revisions and tokens in a
Durable Actor. Postgres still holds pages, history and permissions. Existing canvases stay where
they are.

1. Run `bun run dev` and sign up locally. Stop the server before using the flags command with
   PGlite, which can only be opened by one process at a time.
2. Run `bun run flags enable canvas-actors editor@example.com` with the account's email.
3. Run `bun run dev:actors` and create a canvas. The launcher starts a local runtime on port
   7100 and keeps its state in `data/actors`. Back up this directory along with the database.
   Set `TONDO_ACTORS_PORT` or `TONDO_ACTORS_DATA_DIR` to change those defaults.

For an existing runtime, set `DURABLE_ACTORS_CONTROL_PLANE_URL`, `DURABLE_ACTORS_PROJECT_ID`
and `DURABLE_ACTORS_API_KEY` on the server. Use HTTPS for remote connections. The browser
needs WebSocket access to the runtime. Keep the project key on the server.

With a runtime configured, set `CANVAS_ACTORS_SIGNUP_CAP` to enroll new accounts automatically.
Enrollment stops when this many accounts have the flag, including those enabled by hand.
The default is `0`. Lowering the cap leaves existing accounts and canvases unchanged.

`bun run flags disable canvas-actors editor@example.com` stops assigning actors to new
canvases. To move the account's existing actor canvases back to Postgres too, stop the server,
keep the same runtime configuration and run `bun run actors:move-back editor@example.com`.
When `DATABASE_URL` is set, you must also set `DURABLE_ACTORS_CONTROL_PLANE_URL` to the runtime
that holds the canvases. The command only starts a local runtime automatically for the embedded database.
Wait for the command to finish before restarting the server. Keep the runtime available while
any account still has actor canvases.

Run `bun run actors:check` to check the generated client, `bun run actors:generate` to refresh
it, and `bun run test:actors -- tests/canvasActors.server.test.ts` for an isolated end-to-end
test. The generated client includes the [Durable Actors license](../generated/actors/LICENSE.md).
