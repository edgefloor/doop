# Tondo — a design canvas and MCP server for Whop members

Originally proposed against `659645ac`. The web release and optional hosted mode are implemented locally. See [the release guide](../../TONDO.md) for what ships, deployment configuration and live checks. The remaining text records the original design and rollout plan.

## Product names

Use **Tondo** for the platform in the app, emails, Whop listing and course materials. Use **Orbit** for
Tondo’s built-in agent. A member can open Tondo, connect Codex to follow a lesson or ask Orbit inside the canvas.
Keep the two agents distinct in activity history.

Use **Tondo MCP** as the proposed connection label and `tondo` as the suggested alias in new setup examples.
Preserve existing connection names and protocol identifiers.

The preferred visual direction is **Dough**, with soft lowercase lettering and a rounded triangular opening
in the symbol. Compare the [original and refinements](../../design/tondo/round-02/Dough.html) before choosing
the final artwork. Keep Orbit’s existing course animation distinct from the Tondo mark.

## Release goal

Sell access to a managed service through Whop. Publish the entire fork. Anyone can run their own copy.
Every paying customer starts as the owner of their own one-seat organization. Additional owner-paid seats
come later. Invitees sign in with Whop and use the organization that sponsors them.

Members sign in with Whop, open a canvas and follow the recommended **Connect Codex** setup. Every course
task is demonstrated and tested in Codex using an identified OpenAI model. Members can use any compatible
tool or edit manually. Each person brings their own AI access, including teammates using different clients
on the same canvas.

Start with **one brand per web build**, including the server, email and browser-based MCP setup. This fits one
owner and one identity across workspaces. Changing artwork requires a rebuild. A separate brand per customer
would require decisions about shared links, login, emails and which brand appears before the workspace is known.
Defer that until there is a concrete need.

## Membership policy

Start with a standalone site linked from Whop. The editor gets the full browser window and a first-party session.
Use Whop for checkout, renewals and cancellation. Leave `STRIPE_SECRET_KEY` unset and hide local upgrade flows.
[Tondo’s native billing](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L630) limits workspace growth and leaves existing work accessible.
It cannot enforce this membership policy by itself.

| Visitor                                                 | Hosted service behavior                                                                                    |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Signed out                                              | Show **Sign in with Whop**, **Join the community** and **Source code**. Preserve a safe local return path. |
| Has qualifying Whop product access                      | Create or reopen the owner’s organization. Existing members skip checkout.                                 |
| Has an invitation or sponsored seat (release 2)         | Offer acceptance or open that organization. An individual purchase is optional.                            |
| Signed in without any active organization or invitation | Show Join or Renew, Check again, Switch account and support. No editor or data access.                     |
| Renewal canceled but Whop still grants access           | Keep access through the paid period.                                                                       |
| Owner loses access                                      | Suspend the affected organization, including sponsored seats. Keep data under the retention policy.        |
| Owner rejoins with the same Whop ID                     | Recheck entitlement, restore the same organization and enforce the current seat limit.                     |
| Whop temporarily unavailable                            | Honor an unexpired check only. Otherwise show a retry screen, without sending paid members to checkout.    |

At launch, configure one qualifying Whop product. Confirm that every intended tier has that product and no
unrelated free tier has it. Decide how complimentary access, trials and staff qualify in Whop. Never translate
Whop admin status into site admin. Disable anonymous, cross-organization and public gallery sharing by default.

## Registration and organization ownership

Treat **one Tondo workspace as one Organization** in the hosted edition. Keep the existing workspace IDs and
[owner, admin and member records](../../server/db/schema.ts#L234). Each customer gets an isolated organization
even if they work alone. Whop identifies each person and verifies purchases. The app manages organization
membership, seat assignments and access to designs.

### Release 1 — one owner, one seat

1. **Continue with Whop** authenticates the person. Resolve the local user by Whop subject. A login alone
   cannot open the editor. An existing customer who already qualifies skips checkout.
2. On the first verified purchase, create the organization, its owner membership and the Whop entitlement in
   one database transaction. Extend [workspace creation](../../server/workspaces.ts#L284) with a unique billing
   binding so concurrent callbacks, repeat purchases for the same plan, renewals and webhook retries cannot
   create a second organization. Link the owner’s qualifying purchases to that binding. Keep a stable organization
   ID when the plan changes. A webhook before first sign-in should queue a refresh, never create a second user.
3. Suggest a name such as “Alex’s Studio”, allow a rename or Skip and open the dashboard. No team setup required.
   Show **Organization → Members** with the owner and **1 of 1 seats used**. Give the owner a **Manage on Whop**
   action. Suppress seat purchase and extra organization creation until supported. Enforce both restrictions
   on the server, including direct member additions, automatic invites and administrative defaults.
4. Save the last selected organization as a preference. Recheck permissions on every request. Scope new canvases,
   folders, libraries, agents, automations, imports, copies and MCP operations to that organization. Remove
   the unscoped personal destination from hosted flows. Use [the existing home resolver](../../server/workspaces.ts#L188)
   as a starting point, including [MCP creation](../../server/mcp/tools/canvases.ts#L136). Reject ambiguous
   destinations and moves outside authorized organizations. Prevent deleting the only paid organization through
   the [current delete flow](../../server/workspaces.ts#L466), which returns work to personal spaces.
5. On expiry, suspend access to this organization and preserve its ID, membership records and data under the
   retention policy. Reactivation restores it. A member can later have an independent seat elsewhere. Resolve
   each organization separately so one expired subscription cannot affect unrelated access.

**Privacy before expansion.** [Current workspace permissions](../../server/access.ts#L89) let ordinary members
edit top-level canvases and give admins broader rights. Before adding seats, make existing solo designs private
to their creator by default, with an explicit **Share with organization** action. Enforce that visibility in
lists, search, direct links, previews, exports, realtime rooms and MCP. Do not silently expose earlier work when
someone accepts a seat. Explain ownership and retention of new team designs before the first invitation.

### Release 2 — owner-paid seats

The owner buys capacity through Whop. An invitee needs a Whop login and one assigned seat in that organization.
They can use the sponsored organization without paying for their own community subscription. A seat alone does
not grant access to paid Whop community content, another organization or a new personal organization.

- Start with a server-side mapping from verified Whop products to total seats, for example Solo 1, Team 3
  and Studio 5. These are illustrative bundles. Confirm the products and upgrade path in Whop before selling
  them. Count the owner in every bundle. Use the highest qualifying bundle during overlapping upgrades.
  Never infer seat count from client input or a checkout redirect.
- Store the organization’s payer, qualifying Whop resource and membership references, seat limit, current
  access state and verification timestamps. Keep this separate from [Stripe seat reconciliation](../../server/workspaces.ts#L600),
  which can increase billed quantity after an invitation. Only verified purchases increase capacity.
- Only the owner buys or changes the plan. Let an authorized owner or admin reserve an unused seat with an
  expiring, single-use invite. Count active occupants plus pending reservations against capacity. Serialize
  changes on the organization row and recheck availability inside the transaction. Canceling or expiring
  an invite releases its reservation.
- After Whop sign-in, show the organization name and require explicit acceptance by the intended recipient.
  Bind the invitation to a Whop ID or a verified matching email, with separate email verification if unavailable.
  Replace [automatic acceptance](../../server/workspaces.ts#L807) and [immediate member additions](../../server/workspaces.ts#L1007)
  for hosted seats. Convert the reservation into membership atomically. Replaying a link cannot consume a second seat.
- A sponsored user who later buys their own plan gets a separate organization. Show a switcher only when needed.
  Keep billing controls, resource lists, recent items, MCP operations and grants within their authorized scope.
  Removing a seat closes that person’s access to this organization immediately and returns capacity to the owner.
  Retain shared projects and stop jobs tied to the departing person’s credentials.
- Before a downgrade, ask the owner which seats to keep. At the effective limit, release excess reservations
  and suspend excess seats using a published fallback order, preserving the owner first. Never delete work on
  downgrade. If the owner’s entitlement ends, suspend all seats in that organization. On renewal revalidate
  the current limit before restoring seats. Handle ownership transfer as a separate verified billing change.

**Access rule.** For every protected operation, require an authenticated person, a currently entitled target
organization, an active assigned seat in it and permission for the specific resource. Resolve the organization
from the resource on the server. An invitation link can initiate acceptance only. A non-paying invitee must
be able to reach sign-in and acceptance before the membership screen. A bare Whop login cannot open any canvas.

## Codex setup and course materials

Make **Connect Codex** the primary action during onboarding and in the canvas connection menu. Label it
**Recommended for the course**. Guide members through adding the service’s [remote MCP endpoint](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L847),
approving access and sending a first prompt from Codex. Show **Use another tool** alongside it and offer
**Skip for now**. Remember the member’s choice. Whop access, organization permissions and pricing stay the
same for every client. Never require proof of an OpenAI subscription.

### Member-facing note

Show this beside the setup choices and in the Whop course introduction.

> I use Codex with OpenAI models to demonstrate and test every task in this course. For results closest to
> mine, use Codex with the model, settings and starting files listed in each lesson. You’re welcome to use
> any compatible tool you prefer. Other tools may need different prompts or steps, and results can vary
> even with the same setup.

### How to make each task repeatable

- **Record the setup.** For each task, list the OpenAI model as shown in Codex, reasoning effort where
  available, Codex version or interface, relevant instructions, MCP server release and date tested. Record
  these from the demonstration. The [MCP client label](../../shared/agentBrand.ts#L1) cannot confirm the model.
- **Provide the same starting point.** Supply a clean starter canvas or file set, any reference assets,
  the exact prompt sequence and any manual edits or approvals. Say whether to start a new conversation or
  continue from a specific earlier task. Include a reset point for retries.
- **Define success.** Include a reference result and two or three checks that describe the skill being taught.
  For example, a responsive layout task could require three cards in a row at desktop width, a single column
  on mobile and no horizontal scrolling. Allow variation in copy and decoration when those are incidental.
- **Repeat before publishing.** Rerun the published steps from a clean copy using the specified Codex setup.
  If a required check fails, revise the steps and retest. Document common differences and a recovery prompt.
  Retest affected lessons when a model becomes unavailable or a tool change alters the workflow. Date any
  replacement setup so members know which version matches the recording.

Keep the instructions and reference results in the Whop lessons. This plan assumes no new course platform
or automatic grading inside the editor.

### Connect an external agent

1. Preserve [Tondo’s existing client options](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L72), including Codex, Claude Code and Cursor.
   Offer **Other MCP client** with a copyable public HTTPS endpoint such as `https://app.example.com/mcp`,
   the Streamable HTTP transport and the supported authentication methods. Keep client-specific instructions
   separate from the generic setup. An unlisted client can connect if it supports the transport and authentication.
2. For OAuth, open the service’s [consent flow](../../server/routes/mcp.ts#L21). If signed out, authenticate through
   Whop and resume consent. Show the client, organization and permissions. Issue an MCP grant to the client.
   For clients without browser sign-in, offer [revocable agent keys](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L881) where bearer
   authentication is supported. Keep Whop tokens server-side. External agents use their own model access.
3. Members prompt their chosen agent and see the canvas update live. Provide a sample request, connection
   status and individual disconnect controls. Disconnecting one client leaves other grants and Whop sign-in intact.
4. Scope each grant or agent key to the person and selected organization. Check both on every
   [MCP request](../../server/mcp/http.ts#L95), including reads, lists, search, exports and writes. Enforce the
   current seat and resource permissions. Preserve scope on refresh. Changing organizations in the browser must
   never silently redirect an existing connection. Keep client names informational and validate permissions
   independently. A second organization gets a separate authorization.

### Orbit, the built-in agent

Use **Ask Orbit** in Tondo’s composer
and **Orbit** in settings, task attribution and activity. Keep Codex and other external agents identified
by their own names so members can tell where to send a prompt and which agent made an edit.

Proposed handle: `@orbit`. Check for conflicts with custom agents before enabling it. Keep the existing
[role ID and name lookups](../../shared/agents.ts#L93) compatible with saved tasks and historical mentions.
Test that each supported handle triggers a single task. Do not rewrite member-authored content.

Keep the existing model connection screens and built-in agent available for supported member-supplied
credentials. Explain which actions use a connected provider and any separate provider charges. Check each
provider’s requirements for a commercial hosted deployment before enabling its credential flow. In particular,
[external MCP access](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L729) works independently of the [hosted ChatGPT subscription
connection](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L519). Follow [OpenAI’s hosted-app guidance](https://developers.openai.com/siwc/token-sharing-open-source)
for the latter. Members using their own Codex client need only authorize MCP access to the canvas.

Keep each member’s credentials private and revocable. Default to `RESIDENT_TASK_LIMIT=0` and omit platform-funded
inference credentials. Check [model selection](../../server/agentModel.ts#L554), media tools and background jobs
so one member’s request cannot silently use a teammate’s, owner’s or platform account. If setup is missing,
offer connection choices and preserve manual editing.

## Before launch

- Check Tondo for competing product names, relevant trademarks and available domains before launch.
  Finalize the one-line description and confirm the MCP connection label.
- Supply a square vector mark, light and dark variants if needed, a wordmark or text treatment, accent colors
  for both themes, and a social preview image. Keep the existing typefaces and layout unless the brand requires more.
- Choose the app domain, sender address, support inbox, optional website and sales URLs, privacy and terms links,
  and a public fork URL. Identify any existing deployment and accounts to link.
- Collect the Whop product ID, community or checkout URL and membership management link. Register a Whop OAuth
  app with the exact callback URL. Configure a narrowly scoped server credential for access checks and a
  signed webhook endpoint. Keep sandbox and live settings separate. Publish only variable names in `.env.example`.
- Follow the [project's trademark guidance](../../README.md#license-and-attribution). Replace the Tondo name and mark as service
  branding. Retain the license, applicable notices and dated modification history. Under
  [AGPLv3 §13](https://opensource.org/license/agpl-3-0), prominently offer every remote user free access to the
  Corresponding Source of the running modified version. Include a visible **Source code** link on sign-in,
  membership, signed-in and share screens, and an equivalent offer for MCP users. Point to a public tag or archive
  for each deployed version, including build and installation scripts. Check the full Git history for secrets,
  private assets and customer data before publishing. Verify source access without a Whop membership.

## Implementation order

### 1. Prove sign-in and membership with a real test product

- Follow [Sign in with Whop](https://docs.whop.com/developer/guides/oauth) using OAuth 2.1, PKCE and state.
  Reuse Better Auth’s [generic OAuth integration](../../server/auth.ts#L757) with a dedicated Whop provider.
  Test discovery, callback and profile mapping first. Whop documents explicit authorize, token and userinfo URLs,
  while the current OIDC configuration expects discovery. Configure those endpoints directly if needed.
- Use the verified Whop subject (`sub`, a `user_…` ID) as the durable external identity. Enforce a unique binding
  to one local user. Avoid automatic email-based merges. Existing users should prove ownership of both accounts
  before linking. Disable alternate sign-up and sign-in paths in Whop-only mode. Prevent default workspace joins,
  admin promotion and other onboarding side effects for ineligible users.
- Call [Check User Access](https://docs.whop.com/api-reference/users/check-user-access) from the server with
  `GET /api/v1/users/{id}/access/{resource_id}`. Take the user from verified identity and the product from
  server config. Evaluate `has_access`. Ignore client claims, checkout redirects and email matches.
- Checkpoint: an existing member gets in, a nonmember sees Join, and a member of an unrelated product
  stays out. Prove sign-in and access checks against the configured Whop account before estimating final rollout.

### 2. Provision the one-seat organization

- Implement the release 1 registration flow above. Use an organization entitlement table and an idempotent
  owner provisioning operation. Keep extra seats disabled. Offer the recommended Codex setup and a visible alternative.
- Checkpoint: repeat simultaneous first logins and webhook delivery. Expect one owner, one organization and
  one seat. Confirm two paying users cannot list or open each other’s work, including by direct URL or MCP.
  Verify that returning after renewal reopens the same organization.

### 3. Keep membership current and enforce it on every entry point

- Add one server-side membership decision, separate from workspace roles. Store the last decision and expiry per
  paying Whop user and product in Postgres. Apply that decision to the organization and its assigned seats.
  Check at login, after checkout, on Check again and when the cached check expires. Start with a five-minute maximum age, coalesce simultaneous lookups and rate-limit manual refreshes.
  Require a complete configuration in hosted mode. A missing secret or failed lookup must never enable access.
- Receive [Whop webhooks](https://docs.whop.com/developer/guides/webhooks) at a dedicated raw-body route before
  JSON parsing, following [the existing route order](../../server/routes/webhooks.ts#L6). Verify the signature and
  timestamp using the SDK, check account and product, durably enqueue once per `webhook-id`, then acknowledge
  within five seconds. Subscribe to [membership.activated and membership.updated](https://docs.whop.com/developer/payments/sell-a-subscription)
  for the selected API version. Test expiry, refund and cancellation behavior in staging.
- Invalidate cached access and recheck with Whop on relevant events. Handle duplicates, late deliveries and
  multiple qualifying memberships. Prevent an earlier in-flight lookup from restoring revoked access. Refresh
  active connections at expiry so a missed webhook cannot extend access indefinitely. Propagate changes to
  every server instance. Keep the public source link, sign-in, membership recovery, sign-out and verified webhook
  routes available. Use a distinct membership-required response for accounts without an eligible organization.

| Entry point                                                                                                   | Enforcement                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Browser API](../../server/app.ts#L87)                                                                        | Check access to the target organization after session resolution and before loading data. Preserve canvas and workspace checks.                                                                  |
| [Live joins](../../server/realtime/join.ts#L189) and [open rooms](../../server/realtime/access.ts#L54)        | Disable guest joins in hosted mode. Check before sending data. Disconnect revoked users and invalidate actor tickets if enabled.                                                                 |
| [MCP](../../server/mcp/http.ts#L132) and [agent keys](../../server/agentApi.ts#L154)                          | Check the caller’s seat and target organization on each request, even with a valid token. Cover sync, CLI and editor routes mounted before the session check.                                    |
| [Frame previews](../../server/routes/assets.ts#L44), [uploads and assets](../../server/routes/assets.ts#L173) | Disable public previews by default. Authorize private assets before issuing short-lived scoped URLs for sandboxed frames and rendering. Remove public caching for private data and test exports. |
| [Automations](../../server/automations.ts#L902), integrations and agent queues                                | Check the initiating account at dispatch and before further paid steps. Pause scheduled work on access loss. Cancel running work where supported.                                                |

- Checkpoint: revoke a purchase while a canvas and an MCP client are open. Confirm loss of access on webhook
  processing, then repeat with the webhook withheld and verify the five-minute expiry. Check direct URLs,
  invitation links, signed asset expiry and scheduled runs. Confirm a different organization stays connected. Rejoin
  and verify that the same private work returns. Previously downloaded files cannot be recalled.

### 4. Give the web app and server one source of branding

- Add a small, public, typed profile in `shared/branding.ts` with the names, handle, description, asset paths,
  colors, optional destinations and release source URL. Keep secrets and deployment-specific origins in server
  configuration. Omit unconfigured actions. Validate URLs, required fields and assets at build time.
- Use this profile in React, server templates and a Vite HTML transform for [the initial document](../../index.html#L19).
  Escape values in each output context. Keep assets in `public/` and check the production image. The
  [Dockerfile](../../Dockerfile#L56) already ships the built client and shared modules.
- Checkpoint: build with a long test name containing an ampersand. Confirm the HTML title before JavaScript,
  the sign-in wordmark and a captured support email agree, with no escaping errors or original mark flashing.

### 5. Replace the visible identity across the web experience

- Replace both the square logo and inline agent glyph in [Logo.tsx](../../src/components/Logo.tsx#L8), including
  its loading state. Update [the wordmark](../../src/components/ui/wordmark.tsx#L10), icons, Apple touch icon,
  page description, social metadata and [canvas tab title](../../src/lib/canvasDocumentTitle.ts#L6).
  Apply light and dark [theme tokens](../../src/styles.css#L203) to app controls. Leave user artwork unchanged.
- Review sign-in, onboarding, dashboard, editor, sharing, empty states, settings, admin, accessibility labels,
  error messages and sample content. The English catalog alone has matches in 21 files. Use reserved product and
  MCP server name placeholders supplied centrally by [the translator](../../src/lib/i18n/index.ts#L19). Exclude these from
  caller-required arguments while preserving checks for ordinary placeholders. Update English, Brazilian Portuguese,
  Simplified Chinese and Russian together. Review direct JSX and server errors outside the catalogs too.
- Checkpoint: inspect the same journey on narrow and wide screens in both themes. Verify long labels fit and
  switching languages keeps the brand intact. Keep third-party provider names and marks accurate.

### 6. Route every customer contact to your team

- Replace or hide [website and download links](../../src/lib/siteLinks.ts#L4), [support and sales links](../../shared/billing.ts#L58)
  and [native app promotions](../../src/lib/nativeApp.ts#L12). The existing sales link goes to an upstream calendar.
  Disable the [iOS banner added to canvas HTML](../../server/routes/static.ts#L36) until you have a branded app.
- The [build scripts](../../package.json#L11) generate CLI and Claude extension downloads under `public/`.
  For a web-only release, gate their build and installation prompts, preserve add-on registration, and exclude
  stale packages from the final image. Check direct URLs as well as menus. Retain manual MCP setup.
- Set `BETTER_AUTH_URL`, a production `BETTER_AUTH_SECRET`, SMTP settings, `EMAIL_FROM` and `FEEDBACK_EMAIL`.
  Add `TRUSTED_ORIGINS` only for required additional origins. The default [Compose configuration](../../docker-compose.yml#L9)
  omits `FEEDBACK_EMAIL` and `TRUSTED_ORIGINS`. Pass them through when used.
  Update provider consent names, logos and callback registrations for each enabled integration.
- Brand invitations and support messages in `server/workspaces.ts`, `server/canvasShares.ts` and
  `server/productFeedback.ts`. Check comment links in `server/commentNotifications.ts`. Direct login recovery
  and subscription management to Whop. Remove unused password and email-change screens in hosted mode.
- Checkpoint: capture feedback mail in staging. Test invitation mail when team seats launch.
  No enabled contact, install or sign-in action should send a customer to an upstream account by accident.

### 7. Verify the course workflow and alternative connections

- Adapt the web connection screen, approval dialog, MCP display title, tool instructions, built-in agent
  copy and connection errors. Keep third-party client names accurate. Preserve tool names, guide keys,
  existing frame attributes, webhook headers and stored IDs.
- Keep remote URL setup independent of native desktop installers. Support unlisted compatible clients
  without requiring a matching entry in the client picker.
- Checkpoint: follow the first Whop lesson from a new account through Codex authorization and a live edit.
  Compare the result against the lesson checks. Then choose another client and edit the same canvas. Revoke
  one grant and confirm the other still works. Test an unlisted client with a scoped agent key, an optional
  personal provider connection and manual editing with no AI account. Confirm organization and seat checks
  apply equally to each path.

### 8. Verify the branded build and launch

- On the Node version in `.node-version`, run `bunx vitest run --changed origin/main` plus affected server and
  browser files per [the test guide](../TESTING.md#which-tests-to-run). Relevant coverage includes
  `tests/i18n.test.ts`, `tests/canvasDocumentTitle.test.ts`, `tests/authForm.browser.test.ts`,
  `tests/emailChange.server.test.ts`, `tests/workspaces.server.test.ts` and `tests/mcpConnections.server.test.ts`.
  Also check `tests/oidcAccountLinking.server.test.ts`, `tests/guestCanvas.server.test.ts`,
  `tests/agentApi.server.test.ts`, `tests/frameAssets.server.test.ts` and `tests/automations.server.test.ts`.
  Add hosted-mode tests for access changes, invalid and duplicate webhooks, provider outages, account collisions,
  guest links, live revocation, MCP grant scope, mail and disabled downloads. Verify OAuth and agent-key access,
  live canvas edits, manual editing and personal credential isolation. Test the public fork with Whop off.
- Before enabling extra seats, race two invites for the last seat. Test a non-paying teammate accepting,
  a wrong recipient, duplicate acceptance, revocation during a live session, downgrades and an owner whose
  plan lapses while they have a sponsored seat elsewhere. Check pre-upgrade drafts remain private.
- Check the production container on staging. Inspect rendered copy, outbound links, email, share previews,
  generated exports and MCP responses. Fail CI on new unapproved branding in those surfaces. Repeat after upstream
  merges. Verify the source archive matches the deployed revision and can be built independently.
- If moving an existing installation, back up data and assets, preserve signing secrets, test old links and plan
  for reauthentication on the new origin. Retain the previous image, configuration and source archive for rollback.
  Test isolation with two solo customers before switching traffic. Roll back only to a membership-protected build.
  If unavailable, put the service in maintenance mode while keeping source and support available.

## Effort and follow-up

Budget **18–30 engineering days** for one developer as an initial planning range for release 1. Allow 8–13 for
branding, 7–12 for Whop sign-in, access enforcement, private asset delivery and revocation, and 3–5 for
organization provisioning, solo restrictions and AI connection tests. Allow another **7–12 days** for owner-paid
bundles, invitations, visibility controls, downgrades and team testing in release 2.
Re-estimate after the first Whop sign-in and a sandboxed frame render with protected assets. This assumes a
fresh web deployment, available artwork and the current set of supported integrations. Provider approvals, live account
migration, production and retesting of course materials, and custom model hosting are outside this estimate.

Scope native desktop and mobile apps, CLI distribution, browser and editor extensions, and plugin listings separately.
Each needs its own review of package IDs, signing, update feeds, deep links, store assets and existing installations.
The open-source checkout also excludes [Cloud-only integrations](https://github.com/edgefloor/tondo/blob/pre-tondo/README.md#L240). Keep those out of launch promises.
