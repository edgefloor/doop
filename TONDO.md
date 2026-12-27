# Tondo hosted release

Tondo is an independent fork of [Doop](https://github.com/doop-design/doop). Orbit is the assistant in the editor. The fork uses the existing canvas, workspace and MCP implementations and adds an optional Whop membership layer. Both modes use the Tondo identity.

## Pick the installation

For your own instance, leave `TONDO_HOSTED=false` and follow the [self-hosting guide](README.md#self-hosting). Whop configuration is unnecessary. The hosted mode is for a **fresh installation**, with its own database, origin, secrets and persistent asset storage. Account linking preserves user identity. It does not migrate personal canvases into organizations. Keep the existing instance and its data separate.

Use Node as pinned in [.node-version](.node-version) and Bun. Run `bun install --frozen-lockfile`, `bun run build:tondo` and `node scripts/tondo-smoke.mjs` to verify the web release. The smoke test uses an ephemeral database, example configuration and a loopback listener. It makes no Whop purchases or real sign-ins.

## Configure the hosted installation

1. Set the public HTTPS origin in `BETTER_AUTH_URL`. Put the service behind TLS and route the entire origin, including WebSocket upgrades, to the same web process. Start with one instance. Workspace records and room notifications use process memory.
2. Generate independent random secrets for `BETTER_AUTH_SECRET` and `SECRETS_ENCRYPTION_KEYS`. The latter accepts a key ID and 32 base64-encoded random bytes, for example `k1:<base64>`. Store the secrets outside Git. Keep the same secrets on upgrades and retain previous encryption keys during rotation.
3. Set `ACCESS_PROVIDER=whop`. Legacy `TONDO_HOSTED=true` also enables membership checks. Leave Stripe keys, server-paid model credentials and the external actor control plane unset. Set `WHOP_CLIENT_ID` and register `https://<host>/api/auth/callback/whop` with the [Whop OAuth app](https://docs.whop.com/developer/guides/oauth). The flow uses PKCE and requires a Whop subject and verified email.
4. Set `WHOP_API_KEY` for [product access checks](https://docs.whop.com/api-reference/users/check-user-access) and `WHOP_ACCOUNT_ID` to the account identifier on the webhook envelope. Set `WHOP_PRODUCTS` to qualifying product IDs with total seats, for example `prod_solo:1,prod_team:3`. Replace the examples. Use distinct products for different capacities. The largest active bundle wins. Test every intended product and an unrelated one.
5. Register [signed webhooks](https://docs.whop.com/developer/guides/webhooks) at `https://<host>/webhooks/whop` for membership activation, updates and deactivation where available. Pin the version and confirm the envelope has `account_id` or `company_id`, `data.user.id` and `data.product.id`. Provide the complete `ws_…` secret in `WHOP_WEBHOOK_SECRET`. Events invalidate cached decisions. Access is determined by the product API. The service keeps expired rows for retry on the next access check.
6. Set public HTTPS links for `WHOP_JOIN_URL`, `WHOP_MANAGE_URL`, `TONDO_SUPPORT_URL` and `TONDO_SOURCE_URL`. Use the source archive or public tag for this exact release. The sign-in, recovery, organization and canvas sharing screens link to it. The server exposes `/source` and includes the URL in MCP instructions. Configure SMTP, `EMAIL_FROM` and `FEEDBACK_EMAIL` for notification and feedback mail.
7. Validate `docker compose config --quiet`. Run `docker compose up -d --build` with the hosted configuration in the deployment environment. The Compose build uses the web-only target and omits the desktop connector packages. The direct alternative is `bun run build:tondo` followed by `bun run start` with production variables and a dedicated Postgres `DATABASE_URL`. Migrations run at boot.
8. Verify `/healthz`, `/api/tondo` with `hosted: true`, the public source link in a logged-out session, and a 401 for a signed-out request to `/api/canvases`. Check backups of Postgres and assets together, including a restore. For rollback, retain the previous image, database snapshot, secrets and source. If membership enforcement fails, put the service in maintenance mode.

## Offer more sign-in methods

Whop is the default sign-in method on a membership installation. You can also enable `AUTH_EMAIL_PASSWORD=true` with SMTP verification, [generic OIDC or social providers](docs/self-hosting.md#sign-in-methods-and-account-linking). Keep `ACCESS_PROVIDER=whop` enabled. A member can sign in through any connected provider. The app asks anyone without a connected Whop identity to connect one before entering an organization. Every method requires a current subscription or an accepted sponsored seat.

For example, to offer passwords and one OIDC provider alongside Whop, add these values to the hosted settings above.

```dotenv
ACCESS_PROVIDER=whop
AUTH_EMAIL_PASSWORD=true
AUTH_AUTO_LINK_VERIFIED_EMAIL=true
OIDC_ISSUER=https://id.example.org
OIDC_CLIENT_ID=tondo
OIDC_CLIENT_SECRET=replace-with-your-client-secret
OIDC_PROVIDER_NAME=Studio
```

Automatic linking requires the same verified email on both sides. For different emails, sign in with the existing account first and connect the additional provider. The Whop identity stays attached for billing and seat management.

## Operate organizations

Purchases create an owner organization on sign-in or a subsequent access check. The owner occupies one seat. The organization page lets the owner rename it, manage payment on Whop, reserve seats and remove teammates. Tell the recipient to sign in to Tondo with their own Whop account. They can copy their Whop user ID from the membership or organization page. The owner enters that ID. The recipient sees the invitation in Tondo and explicitly accepts it. Invitations expire in seven days. No email or direct message is sent. A sponsored seat gives access only to the sponsoring organization. The recipient can hold a separate personal subscription.

New designs are private. The creator can share a canvas with the organization or make it private again. Folder restrictions still apply to teammates. Owners should ask departing members to share work the team needs before removing them. This version has no automatic ownership transfer. On downgrade all outstanding reservations are released. The owner and oldest assignments stay active up to capacity. Extra assignments are suspended and can be removed or restored. Expiration suspends the organization without deleting designs. Access checks last at most five minutes and an expired check fails closed during a provider outage. Set and communicate a retention and deletion policy before onboarding customers.

## First course exercise

Open Tondo, choose an organization and sign in to Codex with your own account. Add the remote MCP server displayed at onboarding. With the CLI, run `codex mcp add tondo --url "https://<host>/mcp"` followed by `codex mcp login tondo`. Verify the organization in the consent dialog. Another compatible client can use the same endpoint. A bearer-only client can use an agent key from Settings. Connect Orbit’s model account separately in Settings.

Ask the client to list your canvases, create a canvas called “Lesson 01”, and add a single 1440 × 900 frame with a heading and a primary button. Verify the canvas appears in the correct studio, opens in the browser, and contains both elements. Repeat with a second client, revoke one connection, and verify only that connection stops working. A browser organization switch leaves existing agent connections in their original organization. Disconnect and reconnect to change an authorization.

For each lesson record the date, exact OpenAI model, reasoning effort, starting assets, complete prompt, expected editable elements and acceptance checks. Use Codex for the reference run. Other clients and models are welcome and results will vary. A Tondo membership does not include an AI subscription.

## Release checks

The hosted tests run actual callbacks, cookies, database migrations, OAuth consent, WebSocket connections and MCP requests with a simulated Whop API. Run `bunx vitest run tests/tondo.server.test.ts tests/tondo.browser.test.ts tests/tondoAssets.test.ts`. On staging, repeat with real paid, expired and invited accounts. Check webhook delivery, outages, renewals, protected media inside iOS Safari, exports, private folder visibility, cancellation during a live model call, and billing links. Validate any enabled third-party integration separately. In-flight model calls may finish. Existing downloads cannot be recalled.

## Modification notice

On 2026-12-27 the Tondo fork changed the web identity, mobile layouts, account onboarding, enrollment and seat handling, canvas visibility, agent connections, asset delivery, stored markup, API conventions, native clients and build packaging. See the [migration guide](docs/tondo-upgrade.md) for existing deployments. Retain the upstream copyright notices and [AGPL license](LICENSE). Publish the corresponding source of each release including build scripts and migrations, with secrets, databases, logs and user uploads excluded. The release archive does not include Git history.
