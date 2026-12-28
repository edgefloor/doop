import { existsSync } from 'node:fs'
import { env } from './env.ts'

const installed = existsSync(new URL('../packages/orbit/index.ts', import.meta.url))

export function orbitAvailable() {
  return installed && env.TONDO_ORBIT_ENABLED
}

export function loadOrbit() {
  if (!orbitAvailable()) throw new Error('Orbit is unavailable on this server.')
  return import('../packages/orbit/index.ts')
}
