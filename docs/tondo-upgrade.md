# Upgrading to the Tondo markup format

This release changes saved documents and client protocols. **Plan downtime and rehearse on a restored copy first.** Do not run old and new writers together. The first new server applies [migration 0091](../server/db/migrations/0091_tondo_markup.sql) automatically, including on PGlite. There is no downgrade migration.

## Identity migration

Migration `0092_identity_providers` runs at boot. Start with the **existing OIDC issuer** so the first boot records the correct issuer for existing accounts. Subsequent issuer changes require a separate migration. Keep existing sign-in methods enabled until users have connected alternatives. Unverified local addresses now require an explicit connection through account settings.

Check for conflicts before upgrading. Both queries should return no rows. The migration stops on duplicates so the operator can verify ownership before retrying.

```sql
SELECT provider_id, account_id, count(*) FROM account GROUP BY provider_id, account_id HAVING count(*) > 1;
SELECT user_id, count(*) FROM account WHERE provider_id = 'whop' GROUP BY user_id HAVING count(*) > 1;
```

## Before the maintenance window

1. Record the running image or commit, application origin, Compose project, actual database and asset locations, secret configuration and counts of canvases, frames and versions. Update checkout remotes to `https://github.com/edgefloor/tondo.git`. The repository move does not require changing your app hostname, OAuth callbacks or `/mcp` URL.
2. Review `SELECT count(*) FROM canvases WHERE frame_store = 'actor';` on a deployment with canvas actors. If nonzero, stop the application and use the **old release** to [move those canvases back](self-hosting.md#optional-canvas-actors). Back up the actor runtime first. The migration stops if any canvas still uses an actor.
3. Save unsent work and browser drafts. Stop writes, workers and scheduled imports. Back up the database, assets and secrets together. Use a consistent Postgres dump or storage snapshot. Stop PGlite completely before copying its data directory. Verify restoration on isolated infrastructure with outbound mail, jobs and webhooks disabled.
4. Keep `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `SECRETS_ENCRYPTION_KEYS`, storage locations and existing database credentials unchanged. Keep `TONDO_HOSTED=false` on a personal installation. Rename `DOOP_*` environment keys to `TONDO_*`. Review deployment scripts, proxy headers, build arguments and add-on hooks as well as environment files.

## Docker Compose with an existing volume

The app service is now `tondo`. For an older installation using the bundled database, inspect the current database container **before** replacing it. Run from the old Compose project.

```sh
docker inspect "$(docker compose ps -q db)" --format '{{range .Mounts}}{{println .Destination .Name .Source}}{{end}}'
```

Set `TONDO_PG_VOLUME` to the exact volume name mounted at `/var/lib/postgresql/data`. Keep `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` equal to the existing values. The previous stock configuration used `doop` for all three and `<project>_doop-pg` for the volume. Check `docker volume inspect "$TONDO_PG_VOLUME"` with the name exported in the shell. A misspelling can create an empty database. Preserve any custom bind mount or external `DATABASE_URL` separately. Never run `docker compose down -v` during this upgrade.

### Preserve Docker uploads

Older Compose installations may store uploads inside the app container. Recreating that container can discard the only copy. Inspect the old app's mounts and storage configuration before replacing it. The new Compose file passes the bucket settings through to the app, so check for unused `BUCKET` entries in your environment too.

- If you use object storage, keep the same bucket, endpoint, region and credentials. Switching backends requires a separate data copy.
- If you already mounted a volume at `/app/data/assets`, set `TONDO_ASSETS_VOLUME` to its exact name. For a bind mount or a volume mounted at a parent directory, preserve the original mount and remove any nested mount that would hide the files.
- If your files live inside the container, stop writes and stop the app using the old Compose configuration. Keep the stopped container until the transfer is verified. Record its ID as `OLD_APP`. Run the following in a private backup directory with a fresh volume name. The example uses the old image to copy the files without starting the app.

```sh
set -eu
: "${OLD_APP:?Set OLD_APP to the stopped application container ID}"
export TONDO_ASSETS_VOLUME="tondo-uploads-$(date +%s)"
mkdir -m 700 uploads-backup
docker cp "$OLD_APP:/app/data/assets/." uploads-backup/
image=$(docker inspect --format '{{.Image}}' "$OLD_APP")
docker volume create "$TONDO_ASSETS_VOLUME"
docker run --rm --network none --entrypoint sh \
  -v "$PWD/uploads-backup:/backup:ro" -v "$TONDO_ASSETS_VOLUME:/uploads" \
  "$image" -ec 'test -z "$(ls -A /uploads)" && cp -a /backup/. /uploads/ && diff -qr /backup /uploads'
printf 'TONDO_ASSETS_VOLUME=%s\n' "$TONDO_ASSETS_VOLUME"
```

Save the printed setting in the new Compose project's `.env`. If the copy or comparison fails, keep the old container and resolve the discrepancy before continuing. Check the volume names in the resolved Compose configuration. Update the reverse proxy to use the new service. Start one instance and verify an existing image-backed canvas and export before adding replicas.

## What changes

| Area                    | Action                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stored designs          | The migration converts `data-doop-*` to `data-tondo-*` and `<doop-use>` to `<tondo-use>`. It updates embedded selectors, import and sync markers, saved versions, components, library templates, revision history, comment anchors and pending property undo data. User names, frame titles, uploaded files and ordinary text stay intact. |
| Local HTML and CLI      | Save your edits first. Install the matching `tondo` CLI, sign in again, relink into a clean folder and pull fresh files. Port unpushed edits using the new markup. The old command alias, `.doop` project data and browser preferences are no longer read.                                                                                 |
| Agents and integrations | Update agent headers to `Tondo-Agent`, webhook receivers to `X-Tondo-*`, Slack commands to `/tondo` and MCP clients to `tondo-instructions`. Refresh clients and extensions together so the iframe and clipboard protocols agree. The built-in role is still addressed as `@orbit` or `@designer`.                                         |
| Sync embeds             | Use `/tondo-sync.js`, `window.tondoSync` and `data-tondo-*`. Existing privacy masks and ignore attributes continue to redact content while pages are upgraded.                                                                                                                                                                             |
| Native clients          | Reinstall under the new bundle IDs and reconnect to your server. Configure your own signing credentials and App Store ID before distribution. Desktop self-updates are disabled until you supply a signing key and feed.                                                                                                                   |

## Verify or roll back

Check `/healthz` and `/api/tondo`, compare database counts, then open an existing private canvas. Edit a component instance, inspect a version, follow a comment and verify an image-backed export in Safari. Confirm MCP access, agent attribution, webhook verification and sync masking. Restart once and verify the edit persisted.

To roll back, stop all new writers and restore the **pre-upgrade database and assets together** with the previous image, environment and clients. Keep traffic closed until these checks pass. Restoring a backup discards writes made after that backup.
