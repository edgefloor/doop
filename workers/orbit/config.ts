import type { Isolation } from '../../shared/orbitExecution.ts'

export function workerConfig(env: NodeJS.ProcessEnv) {
  const token = env.ORBIT_WORKER_TOKEN
  const runtime: Isolation = env.ORBIT_TRUSTED_DOCKER === '1' ? 'runc' : 'runsc'
  if (!token || !/^[a-zA-Z0-9_-]{32,128}$/.test(token)) throw new Error('Invalid ORBIT_WORKER_TOKEN')
  function number(name: string, fallback: number, max: number) {
    const n = Number(env[name] ?? fallback)
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error('Invalid ' + name)
    return n
  }
  const name = env.ORBIT_WORKER_ID ?? 'default'
  if (!/^[a-z0-9-]{1,48}$/.test(name)) throw new Error('Invalid ORBIT_WORKER_ID')
  const image = env.ORBIT_IMAGE ?? 'tondo-orbit-guest:1'
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(image)) throw new Error('Invalid ORBIT_IMAGE')
  return {
    name,
    token,
    runtime,
    data: env.ORBIT_DATA ?? './data/orbit-worker',
    image,
    slots: number('ORBIT_SLOTS', 2, 128),
    perUser: number('ORBIT_PER_USER', 1, 16),
    maxWorkspaces: number('ORBIT_WORKSPACES', 200, 10000),
    perUserWorkspaces: number('ORBIT_USER_WORKSPACES', 20, 1000),
    retentionDays: number('ORBIT_RETENTION_DAYS', 30, 3650),
    cpus: number('ORBIT_CPUS', 1, 64),
    memoryMB: number('ORBIT_MEMORY_MB', 2048, 131072),
    storageMB: number('ORBIT_STORAGE_MB', 256, 8192),
    maxMs: 60000 * number('ORBIT_MAX_MINUTES', 30, 240),
  }
}
export type WorkerConfig = ReturnType<typeof workerConfig>
