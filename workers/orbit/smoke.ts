// Run with Node 26 against the local Docker engine after building the guest.
// Uses disposable identities, random credentials, and no Tondo database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { workerConfig } from './config.ts'
import { recoverContainers } from './container.ts'
import { ExecutionManager } from './manager.ts'
import { workerServer } from './http.ts'

const data = mkdtempSync(join(tmpdir(), 'tondo-orbit-'))
const config = workerConfig({
  ORBIT_WORKER_ID: 'test-' + randomBytes(6).toString('hex'),
  ORBIT_DATA: data,
  ORBIT_WORKER_TOKEN: randomBytes(32).toString('hex'),
  ORBIT_IMAGE: process.env.ORBIT_IMAGE,
  ORBIT_STORAGE_MB: '4',
  ORBIT_TRUSTED_DOCKER: process.env.ORBIT_TRUSTED_DOCKER,
})
const manager = new ExecutionManager(config)
const server = workerServer(config, manager)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
assert(address && typeof address === 'object')
const origin = 'http://127.0.0.1:' + address.port
type Lease = { id: string; token: string; state: string }
async function request(path: string, body: object) {
  const response = await fetch(origin + '/v1/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, runtime: config.runtime, worker: config.name }),
  })
  const result = await response.json()
  assert(response.ok && !result.error, result.error)
  return result
}
// Exercise the same renewal contract as the server, including when a cold
// browser launch on a busy machine takes longer than one lease interval.
const active = new Set<Lease>()
const heartbeat = setInterval(() => {
  for (const lease of active)
    void request('renew', lease).catch((err) => {
      if (active.has(lease)) throw err
    })
}, 15000)
async function open(user: string, existing = false) {
  const lease: Lease = await request('open', { scope: { user, thread: 'one', team: 't', canvas: 'c' }, existing })
  for (let i = 0; i < 120 && lease.state !== 'running'; i++) {
    await delay(500)
    lease.state = await request('renew', lease)
  }
  assert.equal(lease.state, 'running')
  active.add(lease)
  return lease
}
async function exec(lease: Lease, command: string) {
  let reply = await request('call', { ...lease, op: { op: 'exec', command, interactive: false, wait: 10000 } })
  let output = ''
  for (let i = 0; i < 12; i++) {
    const { value } = reply
    output += value.output
    if (!value.running) {
      assert.equal(value.exitCode, 0, output)
      return output.trim()
    }
    reply = await request('call', { ...lease, op: { op: 'poll', id: value.id, wait: 10000 } })
  }
  throw new Error('Guest command timed out')
}
try {
  await recoverContainers(config)
  const a = await open('alice')
  const b = await open('bob')
  await exec(
    a,
    `set -e
    test "$(id -u)" = 1000
    test ! -S /var/run/docker.sock
    test -z "$ORBIT_WORKER_TOKEN"
    test -z "$DATABASE_URL"
    test ! -w /opt/orbit
    test ! -e /sys/class/net/eth0
    echo private > demo.txt
    printf '<h1>Orbit</h1>' > index.html
    node -e "require('sharp');require('puppeteer-core')"
    python3 -c 'import PIL'
    bun --version`,
  )
  await exec(
    b,
    `set -e
    test ! -e demo.txt
    node -e "const fs = require('node:fs'); try {
      fs.writeFileSync('oversize', Buffer.alloc(5 * 1024 * 1024))
      throw new Error('Workspace storage limit was not enforced')
    } catch (e) { if (e.code !== 'ENOSPC') throw e } finally { fs.rmSync('oversize', { force: true }) }"`,
  )
  await assert.rejects(request('call', { ...b, token: a.token, op: { op: 'read', path: 'demo.txt', limit: 100 } }))
  const { value: shot } = await request('call', {
    ...a,
    op: { op: 'browse', options: { path: 'index.html', script: 'document.body.innerText' } },
  })
  assert.match(shot.text, /Orbit/)
  assert(shot.image.length > 100)
  active.delete(a)
  await request('close', a)
  active.delete(b)
  await request('manage', { id: 'bob', actor: 'admin', action: 'block' })
  await assert.rejects(request('renew', b))
  await assert.rejects(open('bob'), /disabled/)
  const next = await open('alice', true)
  assert.equal(await exec(next, 'cat demo.txt'), 'private')
  active.delete(next)
  await request('manage', { owner: 'alice', id: next.id, action: 'stop' })
  await assert.rejects(request('renew', next))
  await request('manage', { owner: 'alice', id: next.id, action: 'delete' })
  await assert.rejects(open('alice', true), /unavailable/)
  const { environments, blockedUsers } = await request('status', {})
  assert.deepEqual(blockedUsers, ['bob'])
  assert.equal(environments.length, 1)
  assert.equal(environments[0].state, 'suspended')
  console.log('Orbit smoke passed', config.runtime)
} finally {
  active.clear()
  clearInterval(heartbeat)
  server.close()
  await manager.shutdown()
  await recoverContainers(config)
  rmSync(data, { recursive: true, force: true })
}
