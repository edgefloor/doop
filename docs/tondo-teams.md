# Teams and organizations

## First use

Follow [hosted setup](../TONDO.md#configure-the-hosted-installation) with `ACCESS_PROVIDER=whop`. Configure product capacities, the signed webhook and the Whop billing links. Migration `0097_teams` runs on startup. Independent installations keep their existing workspace controls.

1. Sign in with a qualifying Whop account. Tondo creates a studio and counts its owner as one seat. Open **Organization** in the sidebar to rename it or switch teams.
2. Choose **Create link**. Leave the Whop ID blank for a single-use link, or enter the recipient’s `user_…` ID to require that verified identity. Copy the link and send it privately. It reserves a seat for seven days unless revoked. Tondo sends no messages. Keep invitation query strings out of proxy logs.
3. The recipient signs in with Whop or links Whop to their existing account and chooses **Accept seat** before any purchase prompt. ID-specific invitations also appear on sign-in without the link. A sponsored seat covers that organization. Open **AI connections** at `/connections` for personal model and agent access. AI charges are separate.

## Permissions and private work

Members can share their own canvases, make them private again, or explicitly hand them to the organization owner. Folder permissions apply to shared canvases. Publishing components is a separate action. Owners and admins can limit component publishing, return shared canvases to private, rename the organization, invite teammates, remove ordinary members and review the last 50 changes. Only the owner can change roles, remove admins, prioritize seats and offer ownership.

Leaving or removal revokes access, folder grants and organization credential bindings. Shared canvases pass to the owner. Private canvases stay with their creator and require rejoining to reopen. Arrange handoffs before removing anyone.

## Billing and ownership

Whop decides entitlement. A smaller bundle retains the owner, priority members, then other members, oldest first within each group. Excess assignments are suspended until capacity returns. The oldest reservations that still fit remain valid.

Use **Transfer ownership** on an active member. They have seven days to confirm in **Organization**. The server checks their own Whop products again. Their plan must cover every assigned and reserved seat. A product can fund one organization, so the recipient can replace only an untouched, empty default studio. The outgoing owner becomes an admin and transfers their shared canvases to the new owner. Their private canvases stay private.

Tondo checks product access and never moves, buys or cancels a Whop subscription. Each payer manages their own plan on Whop, including any previous plan after a handoff.
