/** Smoke test a built web release in isolation, with no production accounts or credentials. */
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
const cwd = mkdtempSync(join(tmpdir(), 'tondo-production-'))
const root = fileURLToPath(new URL('../', import.meta.url))
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const base = 'http://127.0.0.1:' + port
symlinkSync(join(root, 'dist'), join(cwd, 'dist'))
const instance = spawn(process.execPath, [join(root, 'server/index.ts')], {
  cwd,
  env: {
    PATH: process.env.PATH,
    HOME: cwd,
    HOST: '127.0.0.1',
    PORT: String(port),
    NODE_ENV: 'production',
    BETTER_AUTH_URL: 'https://tondo.example.org',
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    SECRETS_ENCRYPTION_KEYS: 'test:' + randomBytes(32).toString('base64'),
    ACCESS_PROVIDER: 'whop',
    WHOP_PRODUCTS: 'prod_test:1',
    WHOP_CLIENT_ID: 'app_smoke',
    WHOP_API_KEY: 'placeholder',
    WHOP_ACCOUNT_ID: 'biz_example',
    WHOP_WEBHOOK_SECRET: 'ws_' + randomBytes(32).toString('hex'),
    WHOP_JOIN_URL: 'https://whop.com/example',
    WHOP_MANAGE_URL: 'https://whop.com/manage',
    TONDO_SOURCE_URL: 'https://example.org/source',
    TONDO_SUPPORT_URL: 'https://example.org/contact',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
})
const exit = once(instance, 'exit')
try {
  for (let i = 0; i < 120; i++) {
    if (instance.exitCode !== null) throw Error('Production boot failed')
    const health = await fetch(base + '/healthz').catch(() => null)
    await health?.text()
    if (health?.ok) break
    await delay(250)
  }
  const app = await (await fetch(base + '/organization')).text()
  assert.match(app, /<title>Tondo/)
  const bundle = app.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  assert.ok(bundle)
  const client = await fetch(base + bundle)
  assert.ok(client.ok)
  assert.ok((await client.arrayBuffer()).byteLength > 0)
  const settings = await (await fetch(base + '/api/tondo')).json()
  assert.equal(settings.hosted, true)
  const methods = await (await fetch(base + '/api/oidc-config')).json()
  assert.equal(methods.whop, true)
  assert.equal(methods.emailPassword, false)
  assert.equal(JSON.stringify(settings).includes('placeholder'), false)
  for (const [path, status] of [
    ['/api/canvases', 401],
    ['/cli/tondo-storybook.mjs', 404],
    ['/auth', 200],
  ]) {
    const response = await fetch(base + path)
    await response.text()
    assert.equal(response.status, status, path)
  }
  const source = await fetch(base + '/source', { redirect: 'manual' })
  await source.text()
  assert.equal(source.headers.get('location'), settings.source)
} finally {
  if (instance.exitCode === null) instance.kill('SIGTERM')
  const [code] = await exit
  rmSync(cwd, { recursive: true, force: true })
  assert.equal(code, 0)
}
console.log('Tondo production smoke passed')
