# Tondo security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private reporting — **Security → Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and the impact you believe it has.
Please give maintainers time to investigate before disclosing publicly.

## Default self-hosted mode

- Canvases are private by default; sharing is by invite or an explicit per-canvas link toggle.
- `/i/<frameId>.png` frame images and `/a/<assetId>` uploads are intentionally public-by-unguessable-id (they power og:images and cross-origin embeds).
- Set `BETTER_AUTH_SECRET` and run behind TLS in any real deployment; without SMTP configured, signup is open (no email verification).

For Whop deployments, [hosted mode](TONDO.md) adds organization checks and time-limited asset access. Include the deployment mode in your report and leave out live keys, cookies and private canvas data.
