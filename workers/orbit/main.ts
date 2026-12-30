import { workerConfig } from './config.ts'
import { recoverContainers } from './container.ts'
import { ExecutionManager } from './manager.ts'
import { workerServer } from './http.ts'

const config = workerConfig(process.env)
await recoverContainers(config)
const manager = new ExecutionManager(config)
const server = workerServer(config, manager)
server.listen(4402, process.env.ORBIT_BIND ?? '127.0.0.1', () =>
  console.log('Orbit worker ready', config.name, config.runtime),
)
const leases = setInterval(() => manager.sweep(), 5000)
const retention = setInterval(() => manager.expire(), 3600000)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    clearInterval(leases)
    clearInterval(retention)
    server.close()
    await manager.shutdown()
  })
