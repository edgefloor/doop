<p align="center">
  <img src=".github/assets/tondo.svg" width="210" alt="Tondo">
</p>

<p align="center">
  A shared design canvas for people and AI agents.<br>
  <a href="#quickstart">Quickstart</a> · <a href="#connect-codex">Connect Codex</a> · <a href="#self-hosting">Self-hosting</a> · <a href="#guides">Guides</a>
</p>

Tondo turns HTML into editable frames on a live canvas. Draw a layout, ask **Orbit** to refine it, or connect **Codex** over MCP. You can watch changes arrive, comment on individual elements and link frames into a clickable prototype.

## Quickstart

For local development, install [Node.js](https://nodejs.org/) and [Bun](https://bun.sh). Use the versions pinned in [`.node-version`](.node-version) and [`package.json`](package.json).

```sh
git clone https://github.com/edgefloor/tondo.git tondo
cd tondo
bun install --frozen-lockfile
bun run dev
```

Open [localhost:4300](http://localhost:4300), create an account and open your first canvas. The dev server proxies API, WebSocket and MCP traffic to port 4400. Embedded Postgres stores your work in `data/pg`.

You can edit by hand without a model account. Open **AI connections** in the sidebar to connect Codex or another MCP client. Use the **Orbit** tab to configure the built-in assistant separately.

## Connect Codex

Run these commands for the local development server. For a deployed instance, use the URL from **Connect AI** on your canvas.

```sh
codex mcp add tondo --url http://localhost:4300/mcp
codex mcp login tondo
```

Approve the connection in your browser. Then try this in Codex.

> Create a canvas called “First draft” with one 1440 × 900 landing page. Add a headline and one primary button. Check the result with a screenshot and send me the canvas link.

Course exercises use Codex with OpenAI models so learners can follow the same steps. You can use any compatible MCP client. Results may vary by model and client. Bring your own AI access.

## Self-hosting

**Upgrading an existing installation?** Follow the [breaking upgrade guide](docs/tondo-upgrade.md) before starting this version. Back up the database and [preserve uploaded files](docs/tondo-upgrade.md#preserve-docker-uploads) before replacing the app container.

For a **new** Docker installation, clone the repository and create a local `.env` using [`.env.example`](.env.example) as a reference. Set `BETTER_AUTH_SECRET` once to a long random value, set `BETTER_AUTH_URL` to your public origin and leave `TONDO_HOSTED=false`. Keep `.env` private. See [sign-in methods and account linking](docs/self-hosting.md#sign-in-methods-and-account-linking) for optional OIDC, social and Whop sign-in.

```sh
docker compose up -d --build
```

The web app and API share port 4400. Visit [localhost:4400](http://localhost:4400) for a local installation. For a public installation, forward HTTPS and WebSocket traffic to that port.

Compose keeps PostgreSQL and uploads in separate volumes. Back up both together. To use S3-compatible storage, configure the [object storage variables](.env.example) before the first upload.

| Installation   | Sign-in and access                                                                                               | Setup                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Self-hosted    | Local accounts or configured sign-in providers. Whop is off by default.                                          | [Operations guide](docs/self-hosting.md) |
| Whop community | Whop membership checks and owner-paid seats with your choice of sign-in methods. Start with a separate database. | [Hosted deployment](TONDO.md)            |

## Guides

- [Canvas editor](docs/canvas.md) covers comments, prototypes, design sync, approvals and exports.
- [AI connections](docs/connections.md) covers client authorization, organization selection and developer keys.
- [Teams](docs/tondo-teams.md) covers invitations, sponsored seats and ownership transfers.
- [Brand kits](.context/reference/brands.md) explains how to apply a design system and review updates.
- [Templates](.context/reference/templates.md) covers publishing versions and starting private copies.
- [Learn](.context/reference/learn.md) explains how to publish a lesson and start a private exercise.
- [Orbit](docs/orbit.md) explains how to connect an account and delegate work. [Orbit and Codex](docs/orbit-context.md) shows how to share the same design context with either assistant.
- [MCP and HTTP API](docs/mcp.md) lists tools, agent keys and authentication options.
- [Command line](docs/cli.md) covers working with local files and CI.
- [Linear](docs/linear.md), [Slack](docs/slack.md) and [webhooks](docs/webhooks.md) connect Tondo to your team's workflow.
- [Architecture](docs/architecture/web.md), [contributing](CONTRIBUTING.md) and [security](SECURITY.md) cover development and reporting issues.

## License and attribution

Tondo is an independent fork of [Doop](https://github.com/doop-design/doop), released under the [GNU AGPL v3](LICENSE). The upstream name and logo are trademarks of their respective owner. Tondo uses its own name and artwork.

This fork changes the web interface, mobile layouts, agent onboarding, membership controls and deployment tooling. See the [modification notice](TONDO.md#modification-notice). If you run a modified version over a network, offer its users the corresponding source under the same license.
