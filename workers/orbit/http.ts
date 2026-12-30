import { timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import type { ExecutionScope } from '../../shared/orbitExecution.ts'
import type { WorkerConfig } from './config.ts'
import { wireLimit } from './container.ts'
import { Denied, type ExecutionManager } from './manager.ts'

function validScope(s: ExecutionScope) {
  return (
    s &&
    (s.attempt === undefined ||
      (typeof s.attempt === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.attempt))) &&
    [s.user, s.thread, s.canvas, s.team].every((v) => typeof v === 'string' && v.length <= 256) &&
    s.user &&
    s.thread &&
    s.canvas
  )
}

// Private control plane only. Neither the browser nor the guest receives
// this credential. Installations have independent worker keys.
export function workerServer(config: WorkerConfig, manager: ExecutionManager) {
  const credential = Buffer.from('Bearer ' + config.token)
  return createServer({ requestTimeout: 30000 }, async (req, res) => {
    const supplied = Buffer.from(req.headers.authorization ?? '')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'POST' || supplied.length !== credential.length || !timingSafeEqual(supplied, credential)) {
      res.writeHead(403).end()
      return
    }
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > wireLimit) throw new Denied('Request too large')
        chunks.push(chunk)
      }
      const { id, token, scope, op, owner, action, runtime, existing, worker, discard, actor, quota, draining } =
        JSON.parse(Buffer.concat(chunks).toString())
      if (runtime !== config.runtime || worker !== config.name)
        throw new Denied('Worker identity or isolation mismatch')
      if (owner !== undefined && (typeof owner !== 'string' || !owner)) throw new Denied('Owner required')
      let result: unknown
      switch (req.url) {
        case '/v1/open':
        case '/v1/exists':
          if (!validScope(scope)) throw new Denied('Invalid scope')
          result = req.url === '/v1/open' ? manager.open(scope, existing === true) : manager.exists(scope)
          break
        case '/v1/renew':
          result = manager.renew(id, token)
          break
        case '/v1/call':
          result = await manager.call(id, token, op)
          break
        case '/v1/close':
          await manager.close(id, token, discard === true)
          break
        case '/v1/status':
          result = manager.status(owner)
          break
        case '/v1/drain':
          if (owner !== undefined || typeof actor !== 'string') throw new Denied('Administrator required')
          manager.drain(draining, actor)
          break
        case '/v1/quota':
          if (owner !== undefined || typeof actor !== 'string' || typeof id !== 'string')
            throw new Denied('Administrator required')
          manager.setQuota(id, quota, actor)
          break
        case '/v1/manage':
          if (!['block', 'allow', 'delete', 'stop'].includes(action)) throw new Denied('Unknown action')
          await manager.manage(id, owner, action, actor)
          break
        case '/v1/download': {
          if (!owner) throw new Denied('Owner required')
          const path = manager.download(id, owner)
          res.setHeader('Content-Type', 'application/x-tar')
          await pipeline(createReadStream(path), res)
          return
        }
        default:
          throw new Denied('Unknown operation')
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(result ?? true))
    } catch (error) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      const denied = error instanceof Denied
      res.writeHead(denied ? 409 : 503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: denied ? error.message : 'Workspace execution failed' }))
    }
  })
}
