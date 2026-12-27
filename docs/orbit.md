# Orbit

[← Tondo](../README.md)

Orbit is the assistant built into Tondo. An external client such as [Codex](../README.md#connect-codex) runs separately and connects through MCP. Connecting a client does not configure Orbit.

## Start a task

1. Open **Settings** and connect a model account. The options depend on the server configuration.
2. Open a canvas. Use **Ask Orbit** to describe a change, or mention `@orbit` in a comment on a specific element. If a custom agent already uses that handle, use `@designer`.
3. Watch the frame update on the canvas. Leave a follow-up in the same thread to refine the result.

For a first task, select a heading and ask Orbit to shorten it to six words while preserving the font and layout. Check that the heading changed and the rest of the frame stayed intact.

## Accounts and usage

In a Whop organization, each person connects their own model account. A sponsored seat covers Tondo access. Your model provider handles AI usage separately.

For self-hosting, the default `RESIDENT_TASK_LIMIT=0` requires a connected account from the first task. Operators who want to fund tasks can configure a server provider and a task allowance in [the environment template](../.env.example). Keep server-funded models disabled for [Whop deployments](../TONDO.md).

## Course reference runs

Record the exact model, reasoning effort, prompt, starting assets and expected edits for each exercise. Check the resulting design against those criteria. See the [sample exercise](../TONDO.md#first-course-exercise) for a complete MCP walkthrough.
