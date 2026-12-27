# Contributing to Tondo

Start with the [local setup](README.md#quickstart). Keep compatibility with existing canvases and include a focused test for behavior changes. For security reports, use the [private reporting instructions](SECURITY.md).

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced by commitlint via a git hook:

```
feat: add frame snap guides
fix(server): close stale websocket rooms
chore: bump dependencies
```

Common types: `feat`, `fix`, `chore`, `refactor`, `style`, `docs`, `test`, `ci`, `perf`.

## Code style

- **Oxfmt** formats everything (`bun run format`); no semicolons, single quotes, 120 columns.
- **oxlint** (`bun run lint`, type-aware via tsgolint) covers TS + React hooks, the `process.env` ban and the component-layer rules. Warnings fail CI like errors.
- **`bun run typecheck`** must pass.

A pre-commit hook (husky + lint-staged) runs oxlint and Oxfmt on staged files, and a commit-msg hook validates the message. Hooks install automatically via `bun install` (the `prepare` script).

CI runs typecheck, lint, format check, build and the test suite (in four shards) as parallel jobs on every push and PR.
